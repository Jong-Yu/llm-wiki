"""개인 AI 그림 문자 복구 후보: stdout에는 단일 terminal JSONL만 출력한다."""

import argparse
import asyncio
import json
from pathlib import Path

from core.client.analysis import read_token
from core.client.source_image_recovery import DEFAULT_TIMEOUT, read_request, recover_images
from core.client.transport import AnalysisClientError
from tools.cli_io import AI_PROVIDERS, cancellation_file


class _Parser(argparse.ArgumentParser):
    def error(self, message):
        # 인자 원문이나 토큰 경로를 stdout/stderr에 노출하지 않는다.
        raise AnalysisClientError("image_recovery_invalid_arguments")


def emit(value):
    print(json.dumps(value, ensure_ascii=False, separators=(",", ":")), flush=True)


def emit_error(error):
    code = error.code if isinstance(error, AnalysisClientError) else "image_recovery_client_failed"
    emit({"schema_version": 1, "type": "error", "ok": False, "error": {"code": code}})


def main():
    terminal_exit_code = None
    try:
        parser = _Parser(description="Create unapproved text candidates for selected PPTX slide images.")
        for name in ("server", "tenant"):
            parser.add_argument("--" + name, required=True)
        for name in ("token-file", "work-dir", "request-file"):
            parser.add_argument("--" + name, type=Path, required=True)
        parser.add_argument("--profile")
        parser.add_argument("--cancel-file", type=Path)
        parser.add_argument("--ai-provider", choices=AI_PROVIDERS, default="codex")
        parser.add_argument("--ai-cli")
        parser.add_argument("--ai-model")
        parser.add_argument("--ocr-language", default="kor+eng")
        parser.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT)
        args = parser.parse_args()
        request, token = read_request(args.request_file), read_token(args.token_file)
        with cancellation_file(args.cancel_file, prefix="wiki-image-recovery-cancel-") as cancel_file:
            try:
                result = asyncio.run(recover_images(base_url=args.server, tenant=args.tenant, token=token,
                    request=request, work_dir=args.work_dir, profile=args.profile, cancel_file=cancel_file,
                    provider=args.ai_provider, cli=args.ai_cli, model=args.ai_model,
                    ocr_language=args.ocr_language, timeout=args.timeout))
            except Exception as error:
                # 늦은 종료 신호가 오류 응답을 끊지 않도록 신호 처리기를 복원하기 전에 출력한다.
                emit_error(error)
                terminal_exit_code = 1
            else:
                emit(result)
                terminal_exit_code = 0
        return terminal_exit_code
    except Exception as error:
        # 출력 후 임시 파일 정리 실패는 종료 코드로 전달해 terminal 한 줄을 유지한다.
        if terminal_exit_code is None:
            emit_error(error)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
