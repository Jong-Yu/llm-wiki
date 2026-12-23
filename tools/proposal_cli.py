"""추출안 전용 개인 실행 CLI. stdout은 proposal-cli-v1 JSONL, stdin은 취소만 받는다."""

import argparse
import asyncio
from pathlib import Path

from core.client.analysis import read_token
from core.client.ai import create_adapter
from core.client.proposal import run_proposal
from core.client.proposal_records import PROTOCOL
from core.client.transport import client_error_code
from tools.cli_io import add_ai_arguments, cancellation_handler, emit_json as emit


async def execute(args, token):
    event = asyncio.Event()
    with cancellation_handler(event.set):
        adapter = create_adapter(args.ai_provider, cli=args.ai_cli, model=args.ai_model,
            # 문서 전체는 한 번의 답이 15분을 넘는다. 처음 등록과 같은 제한을 쓰고 한 문장만 짧게 둔다.
            timeout_seconds=args.ai_timeout or (900 if args.sentence_sha256 else 3600)) if args.run_ai else None
        return await run_proposal(base_url=args.server, tenant=args.tenant, token=token, profile=args.profile,
            work_dir=args.work_dir, proposal_id=args.proposal_id, execution_id=args.execution_id,
            request_id=args.request_id, expected_proposal_revision=args.expected_proposal_revision,
            reason=args.reason, adapter=adapter, semantic_check=args.semantic_check, resume_dir=args.resume_dir,
            sentence_sha256=args.sentence_sha256, part_cache=args.part_cache,
            cancel=args.cancel, receipt_request_id=args.receipt_request_id, on_event=emit, cancel_event=event)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Explicit personal re-extraction to a proposal candidate; emit proposal-cli-v1 JSONL.")
    for name in ("server", "tenant", "proposal-id"):
        parser.add_argument("--" + name, required=True)
    for name in ("profile", "execution-id", "request-id", "expected-proposal-revision"):
        parser.add_argument("--" + name)
    parser.add_argument("--reason", default="Explicit personal AI re-extraction")
    parser.add_argument("--sentence-sha256", help="Require this exact single-sentence execution. Never use the full document.")
    for name in ("token-file", "work-dir"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--resume-dir", type=Path, help="Exact prior work_dir. Reconcile reads only unless --run-ai is explicit.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--run-ai", action="store_true", help="Execute personal AI; submit a candidate only, never apply canonical.")
    mode.add_argument("--cancel", action="store_true", help="Cancel the specified server execution without running AI.")
    mode.add_argument("--receipt-request-id", help="Read the exact proposal link receipt without executing or resubmitting.")
    parser.add_argument("--semantic-check", action="store_true")
    parser.add_argument("--part-cache", type=Path, help="Protected local cache of finished extraction parts, shared with registration (D-193).")
    add_ai_arguments(parser, default_timeout=None)
    args = parser.parse_args(argv)
    try:
        value = asyncio.run(execute(args, read_token(args.token_file)))
    except (KeyboardInterrupt, asyncio.CancelledError):
        value = {"ok": False, "status": "cancelled", "candidate_saved": None,
                 "error": {"code": "proposal_cancel_unconfirmed"}}
    except Exception as error:
        code = client_error_code(error) or ("client_input_or_file_error" if isinstance(error, (OSError, ValueError)) else "proposal_execution_failed")
        value = {"ok": False, "status": "failed", "candidate_saved": None, "error": {"code": code}}
    try:
        emit({"protocol": PROTOCOL, "type": "result", "canonical_saved": False, "human_approval": False,
              "diagnostics_saved": False, "receipt": None, **value})
    except BrokenPipeError:
        return 1
    return 130 if value["status"] == "cancelled" else 0 if value["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
