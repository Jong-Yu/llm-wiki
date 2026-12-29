# 명령줄과 PC 앱이 개인 분석을 실행하는 입구다. 옵션을 core.client.analysis.prepare에 연결한다.
# asyncio.run은 비동기 인계 흐름을 실행하고, 성공은 stdout JSON, 실패 안내는 stderr JSON으로 출력한다.

"""작업 PC에서 원본을 받거나 명시적으로 개인 AI 분석·저장까지 실행한다."""

import argparse
import asyncio
import json
from pathlib import Path
import sys

from core.client.analysis import AnalysisClientError, prepare, read_token
from core.client.transport import client_error_code
from tools.cli_io import add_ai_arguments, cancellable


# 명령줄 값을 읽고 보호된 토큰 파일을 확인한 다음, 인계 비동기 함수를 한 번 실행한다.
def main():
    parser = argparse.ArgumentParser(description="Prepare one authenticated analysis job through API and MCP.")
    parser.add_argument("--server", required=True)
    parser.add_argument("--tenant", required=True)
    job_scope = parser.add_mutually_exclusive_group(required=True)
    job_scope.add_argument("--job-id")
    job_scope.add_argument("--batch-jobs", type=Path,
                           help="JSON list of explicitly selected job_id/expected_job_revision pairs (1-8).")
    parser.add_argument("--expected-job-revision", help="Exact job revision observed before explicit execution.")
    parser.add_argument("--execution-claim-id", help="Server-issued device claim for an approved conversion workflow.")
    parser.add_argument("--semantic-check", action="store_true", help="Run a separate personal semantic check and retain its report before graph save.")
    parser.add_argument("--token-file", type=Path, required=True)
    parser.add_argument("--work-dir", type=Path, required=True)
    parser.add_argument("--session-registry", type=Path,
                        help="Protected local AI session references; defaults to work-dir/ai-session-refs.")
    parser.add_argument("--part-cache", type=Path,
                        help="Protected local cache of finished extraction parts kept across runs (D-190).")
    parser.add_argument("--reclaim", action="store_true", help="Explicitly request a new run after expiry or a stopped/failed report.")
    parser.add_argument("--prepare-input", action="store_true", help="Receive and verify a fixed read_source input and its published ruleset.")
    parser.add_argument("--context-document", action="append", default=None, help="Explicit required context document (up to eight).")
    parser.add_argument("--profile", help="Keep this authorized view profile throughout every AI stage.")
    # action='store_true'는 옵션을 붙인 경우만 True다. 기존 인계 명령이 갑자기 AI를 호출하지 않게 한다.
    parser.add_argument("--run-ai", action="store_true", help="Explicitly run personal AI analysis and submit server results.")
    # 문서 전체의 관계 추출은 한 번에 15분을 넘길 수 있다(184슬라이드 정리본 실측 900초 초과).
    add_ai_arguments(parser, default_timeout=3600)
    parser.add_argument("--compact-extraction", action="store_true",
                        help="Use compact Codex host instructions for graph extraction. Requires --run-ai and Codex.")
    parser.add_argument("--input-view", choices=("full", "current-review-v1"), default="full",
                        help="Explicit model input view; full frozen inputs and published rules remain preserved.")
    from core.client.ai.rule_selection import RULES_VIEWS
    parser.add_argument("--rules-view", choices=RULES_VIEWS, default="full",
                        help="Select stage-specific model instructions; retain and verify the full frozen ruleset.")
    args = parser.parse_args()
    if args.compact_extraction and (not args.run_ai or args.ai_provider != "codex"):
        parser.error("--compact-extraction requires --run-ai with --ai-provider codex")
    try:
        token = read_token(args.token_file)
        adapter = None
        if args.run_ai:
            from core.client.ai import create_adapter
            adapter = create_adapter(args.ai_provider, cli=args.ai_cli, model=args.ai_model,
                                     timeout_seconds=args.ai_timeout, compact_extraction=args.compact_extraction)
        async def execute(job_id, expected_job_revision):
            return await prepare(base_url=args.server, tenant=args.tenant, job_id=job_id,
                                     token=token, work_dir=args.work_dir, reclaim=args.reclaim,
                                     adapter=adapter, profile=args.profile, expected_job_revision=expected_job_revision,
                                     semantic_check=args.semantic_check, input_view=args.input_view, rules_view=args.rules_view,
                                     session_registry=args.session_registry, execution_claim_id=args.execution_claim_id,
                                     part_cache=args.part_cache,
                                     prepare_input=args.prepare_input, context_documents=[{
                                         "document": document, "required": True, "reason": "Explicit CLI context selection"}
                                         for document in args.context_document] if args.context_document is not None else None)
        if args.batch_jobs is not None:
            if args.expected_job_revision is not None or args.execution_claim_id is not None or not args.run_ai:
                raise AnalysisClientError("invalid_analysis_batch")
            from core.client.analysis_batch import run_selected, selection
            with args.batch_jobs.open("rb") as source:
                raw = source.read(8193)
            if len(raw) > 8192:
                raise AnalysisClientError("invalid_analysis_batch")
            selected = selection(json.loads(raw))
            operation = run_selected(selected, execute)
        else:
            operation = execute(args.job_id, args.expected_job_revision)
        result = asyncio.run(cancellable(operation))
    except (AnalysisClientError, OSError, ValueError) as error:
        code = error.code if isinstance(error, AnalysisClientError) else "client_input_or_file_error"
        print(json.dumps({"ok": False, "error": {"code": code}}), file=sys.stderr)
        raise SystemExit(1) from None
    except (KeyboardInterrupt, asyncio.CancelledError):
        # Ctrl+C도 자기 실행만 종료한다. 이미 저장한 결과와 작업 폴더의 초안은 유지한다.
        print(json.dumps({"ok": False, "error": {"code": "ai_cancelled"}}), file=sys.stderr)
        raise SystemExit(130) from None
    except Exception as error:
        # 전송/SDK 예외의 원문에는 자격 증명·주소가 있을 수 있어 출력하지 않는다.
        print(json.dumps({"ok": False, "error": {"code": client_error_code(error) or "connection_failed"}}), file=sys.stderr)
        raise SystemExit(1) from None
    ok = result.get("status") != "partial_failure"
    print(json.dumps({"ok": ok, **result}, ensure_ascii=False))
    if not ok:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
