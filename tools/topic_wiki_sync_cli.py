"""서버의 추출 글로 주제별 위키를 만들거나 바뀐 만큼 다시 쓴다. stdout은 JSONL이고 stdin은 취소만 받는다."""

import argparse
import asyncio
from pathlib import Path

import httpx2

from core.client.ai import create_adapter
from core.client.analysis import read_token, server_url
from core.client.topic_wiki_sync import sync_topic_wiki
from core.client.transport import client_error_code
from tools.cli_io import add_ai_arguments, cancellable, emit_json


async def execute(args, token):
    adapter = create_adapter(args.ai_provider, cli=args.ai_cli, model=args.ai_model, timeout_seconds=args.ai_timeout)
    async with httpx2.AsyncClient(base_url=server_url(args.server) + "/", headers={"Authorization": "Bearer " + token},
            timeout=60, trust_env=False, follow_redirects=False) as http:
        return await cancellable(sync_topic_wiki(http, tenant=args.tenant, profile=args.profile, adapter=adapter,
                                                 cache=args.cache, emit=emit_json))


def main(argv=None):
    parser = argparse.ArgumentParser(description="Build or update the workspace topic wiki with personal AI.")
    for name in ("server", "tenant"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--profile")
    parser.add_argument("--token-file", required=True, type=Path)
    parser.add_argument("--cache", required=True, type=Path, help="Protected local folder of finished steps; emptied after saving.")
    add_ai_arguments(parser, default_timeout=1800)
    args = parser.parse_args(argv)
    try:
        value = {"ok": True, **asyncio.run(execute(args, read_token(args.token_file)))}
    except (KeyboardInterrupt, asyncio.CancelledError):
        value = {"ok": False, "status": "cancelled"}
    except Exception as error:
        code = client_error_code(error) or ("client_input_or_file_error" if isinstance(error, (OSError, ValueError)) else "topic_wiki_failed")
        value = {"ok": False, "status": "failed", "error": {"code": code}}
    emit_json({"type": "result", **value})
    return 130 if value["status"] == "cancelled" else 0 if value["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
