"""올리기 전 원본 확인: 서버에 접속하지 않으며 결과 한 줄만 출력한다. 값·경로·예외 원문은 출력하지 않는다."""

import argparse
import asyncio
import json
from pathlib import Path

from core.client.source_check import check_source
from core.client.transport import AnalysisClientError
from tools.cli_io import AI_PROVIDERS, cancellation_file


def main():
    parser = argparse.ArgumentParser(description="Read a local original and look for passwords, keys and resident numbers before upload.")
    parser.add_argument("--file", type=Path, required=True, help="A private copy made for this check; it is deleted afterwards.")
    parser.add_argument("--format", required=True)
    parser.add_argument("--filename", required=True)
    parser.add_argument("--cancel-file", type=Path)
    parser.add_argument("--ocr", choices=["auto", "never", "always"], default="auto")
    parser.add_argument("--ocr-language", default="eng")
    parser.add_argument("--ai-provider", choices=AI_PROVIDERS)
    parser.add_argument("--ai-cli")
    parser.add_argument("--ai-model")
    args = parser.parse_args()
    ai = {"provider": args.ai_provider, "cli": args.ai_cli, "model": args.ai_model} if args.ai_provider else None
    with cancellation_file(args.cancel_file, prefix="wiki-source-check-") as cancel_file:
        try:
            result = {"ok": True, **asyncio.run(check_source(path=args.file, format=args.format, filename=args.filename,
                ocr=args.ocr, ocr_language=args.ocr_language, ai=ai, cancel_file=cancel_file))}
        except Exception as error:
            result = {"ok": False, "code": error.code if isinstance(error, AnalysisClientError) else "source_check_failed"}
    print(json.dumps(result), flush=True)
    raise SystemExit(0 if result["ok"] else 1)


if __name__ == "__main__":
    main()
