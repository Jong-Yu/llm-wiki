"""합친 그래프의 대상 번호와 원문 좌표를 유지하며 묶음별 진단을 합친다."""

from copy import deepcopy

from core.client.transport import AnalysisClientError
from core.common.json_codec import canonical_json_bytes
from core.modules.analysis_results.diagnostics import MAX_DIAGNOSTIC_BYTES, SEMANTIC_RULES, UNRESOLVED_VERDICTS


def merge(reports):
    """묶음 보고를 합치며 한도를 넘으면 진단을 잘라내지 않는다.

    한 번에 추출할 때와 같은 기준(D-191)이다. 누락·미독·애매함은 막지 않고 진단으로 저장한다."""
    result = {"schema_version": 1, "reviewer_kind": "ai_self_check", "warnings": [],
              "omissions": [], "unread_ranges": [], "reviewed_ranges": [], "findings": []}
    rules = {name: [] for name in SEMANTIC_RULES}
    has_v2 = False
    ranges = []
    for report in reports:
        # 독립 묶음은 검토한 줄이 없어도 빠진 범위 전체를 미독으로 기록했다.
        if (report["reviewer_kind"] != "ai_self_check"
                or not report["reviewed_ranges"] and not report["unread_ranges"]):
            raise AnalysisClientError("segmented_review_incomplete")
        finding_map = {}
        for key in ("warnings", "omissions", "unread_ranges"):
            for text in report[key]:
                if text not in result[key]:
                    result[key].append(text)
        ranges.extend((item["start_line"], item["end_line"]) for item in report["reviewed_ranges"])
        for index, item in enumerate(report["findings"]):
            finding = deepcopy(item)
            if finding not in result["findings"]:
                result["findings"].append(finding)
            finding_map[index] = result["findings"].index(finding)
        if report["schema_version"] == 2:
            has_v2 = True
            if report["semantic_check"] is not None:
                raise AnalysisClientError("segmented_diagnostic_mismatch")
            for item in report["rule_results"]:
                rules[item["rule_id"]].append({**item,
                    "finding_indices": [finding_map[index] for index in item["finding_indices"]]})
    combined = []
    for start, end in sorted(ranges):
        if combined and start <= combined[-1][1] + 1:
            combined[-1][1] = max(combined[-1][1], end)
        else:
            combined.append([start, end])
    result["reviewed_ranges"] = [{"start_line": start, "end_line": end} for start, end in combined]
    if has_v2:
        result.update(schema_version=2, semantic_check=None, rule_results=[])
        for name in SEMANTIC_RULES:
            values = rules[name]
            indices = sorted({index for value in values for index in value["finding_indices"]})
            statuses = {value["status"] for value in values}
            if len(values) != len(reports) and "fail" not in statuses:
                # v1에 규칙별 판정이 없어도 근거가 있는 실패는 보존하고, 일부 통과는 전체로 넓히지 않는다.
                statuses.add("not_run")
                reason = "일부 구간에는 규칙별 판정이 없어 전체 문서 판정을 확정하지 않았습니다."
            else:
                reason = "\n".join(dict.fromkeys(value["reason"] for value in values))
            status = next((candidate for candidate in ("fail", "error", "not_run", "pass")
                           if candidate in statuses), "not_applicable")
            # v1이나 판정에 직접 연결되지 않은 의견도 같은 규칙의 미실행 여부에 영향을 준다.
            if status == "not_run" and any(item["rule_id"] == name and item["verdict"] not in UNRESOLVED_VERDICTS
                                           for item in result["findings"]):
                status = "error"
            if len(reason) > 2000:
                raise AnalysisClientError("segmented_diagnostic_limit")
            if name == "R-S10" and status == "pass" and result["unread_ranges"]:
                # 묶음 검사 뒤 발견한 미독은 원래 판정과 근거를 남기고 전체 통과만 막는다.
                status = "error"
                message = "미독 구간이 있어 묶음의 R-S10 통과 판정을 문서 전체에 적용할 수 없습니다."
                if len(message) + 1 + len(reason) <= 2000:
                    reason = message + "\n" + reason
                else:
                    result["warnings"].append(message)
            result["rule_results"].append({"rule_id": name, "status": status, "reason": reason,
                "finding_indices": indices})
    if (any(len(result[key]) > 100 for key in ("warnings", "omissions", "unread_ranges", "reviewed_ranges", "findings"))
            or len(canonical_json_bytes(result)) > MAX_DIAGNOSTIC_BYTES):
        raise AnalysisClientError("segmented_diagnostic_limit")
    return result
