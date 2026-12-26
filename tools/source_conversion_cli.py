"""개인 PC 원본 변환기: stdout은 구조화 JSONL이며 토큰·예외 원문을 출력하지 않는다."""

import argparse
import asyncio
import json
from pathlib import Path

from core.client.analysis import read_token
from core.client.source_conversion import convert_source, MAX_CONVERSION_SECONDS, MAX_IDLE_SECONDS
from core.client.source_conversion_formats import diagnostics
from core.client.transport import AnalysisClientError
from tools.cli_io import cancellation_file


def emit(value):
    print(json.dumps(value, ensure_ascii=False), flush=True)


def main():
    parser = argparse.ArgumentParser(description="Convert a fixed source on this PC; optionally store its client-reported text.")
    parser.add_argument("--diagnose", action="store_true")
    for name in ("server", "tenant", "source-id", "source-version", "source-sha256", "registration-revision"):
        parser.add_argument("--" + name)
    parser.add_argument("--profile")
    parser.add_argument("--request-id")
    parser.add_argument('--resume-report', action='store_true', help='Resume the same saved report without downloading or converting the original.')
    parser.add_argument('--report-sha256')
    parser.add_argument("--token-file", type=Path)
    parser.add_argument("--work-dir", type=Path)
    parser.add_argument("--cancel-file", type=Path)
    parser.add_argument("--checked", type=Path, help="Folder with the reading made before upload; reused only for the same file and options.")
    parser.add_argument("--submit", action="store_true", help="Store the conversion report separately from the original.")
    parser.add_argument("--ocr", choices=["auto", "never", "always"], default="auto")
    parser.add_argument("--ocr-language", default="eng")
    parser.add_argument("--page", type=int, help="Re-OCR only this PDF page as an unsubmitted review candidate.")
    parser.add_argument("--ai-provider", choices=("codex", "claude"),
                        help="Read low-confidence and code pictures again with this personal AI.")
    parser.add_argument("--ai-cli")
    parser.add_argument("--ai-model")
    parser.add_argument("--timeout", type=float, default=MAX_CONVERSION_SECONDS,
                        help="Total conversion limit in seconds (maximum 1800).")
    parser.add_argument("--idle-timeout", type=float, default=MAX_IDLE_SECONDS,
                        help="Limit without a changed checkpoint in seconds (maximum 120).")
    args = parser.parse_args()
    if args.page is not None and (not 1 <= args.page <= 1_000_000 or args.submit or args.resume_report):
        parser.error("--page는 1~1000000 사이의 PDF 쪽 번호이며 --submit 또는 --resume-report와 함께 쓸 수 없습니다.")
    if args.diagnose:
        emit({"schema_version": 1, "type": "result", "ok": True, "diagnostics": diagnostics()})
        return
    for name in ("server", "tenant", "source_id", "source_version", "source_sha256", "registration_revision", "token_file", "work_dir"):
        if getattr(args, name) is None:
            parser.error("--" + name.replace("_", "-") + " is required unless --diagnose is used")
    # 신호는 취소 파일로 바꿔 전달하며 전송 중인 저장 응답을 중간에 버리지 않는다.
    with cancellation_file(args.cancel_file, prefix="wiki-conversion-cancel-") as cancel_file:
        try:
            options = {"selected_page": args.page} if args.page is not None else {}
            from core.client.source_conversion_resume import resume_report
            execute = resume_report if args.resume_report else convert_source
            if args.ai_provider and not args.resume_report and args.page is None:
                options["ai"] = {"provider": args.ai_provider, "cli": args.ai_cli, "model": args.ai_model}
            if args.checked and not args.resume_report:
                options["checked"] = args.checked
            if args.resume_report:
                options['report_sha256'] = args.report_sha256
            result = asyncio.run(execute(base_url=args.server, tenant=args.tenant, token=read_token(args.token_file),
                source_ref={key: getattr(args, key) for key in ("source_id", "source_version", "source_sha256", "registration_revision")},
                work_dir=args.work_dir, profile=args.profile, request_id=args.request_id, cancel_file=cancel_file,
                submit=args.submit, ocr=args.ocr, ocr_language=args.ocr_language, timeout=args.timeout,
                idle_timeout=args.idle_timeout, on_event=emit, **options))
            # 시작 전 오류에는 변환 방법이 없다. 로컬 진단은 보존하고 UI에는 null로 보낸다.
            converted = result.get("conversion")
            emit({**result, "type": "result", "conversion": converted if converted and converted.get("method") else None})
            raise SystemExit(130 if result["state"] == "cancelled" else 0 if result["ok"] else 1)
        except (AnalysisClientError, OSError, ValueError) as error:
            emit({"schema_version": 1, "type": "error", "ok": False,
                "error": {"code": error.code if isinstance(error, AnalysisClientError) else "client_input_or_file_error"}})
            raise SystemExit(1) from None


if __name__ == "__main__":
    main()
