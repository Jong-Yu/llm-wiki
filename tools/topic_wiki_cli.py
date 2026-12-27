"""추출 글 파일들로 주제별 위키를 만들어 새 폴더에 쓴다. 서버와 실제 위키 자료는 바꾸지 않는다."""

import argparse
import asyncio
import json
from pathlib import Path

from core.client.ai import create_adapter
from core.client.topic_wiki import Builder, split_documents, write_wiki
from tools.cli_io import add_ai_arguments, emit_json


async def execute(args):
    documents = [{"id": number, "document": path.name, "content": path.read_text("utf-8")} for number, path in enumerate(args.document, 1)]
    builder = Builder(create_adapter(args.ai_provider, cli=args.ai_cli, model=args.ai_model,
                                     timeout_seconds=args.ai_timeout), args.work_dir, emit_json)
    if args.plan_only:
        plan = await builder.plan(split_documents(documents))
        emit_json({"type": "plan", "plan": plan})
        return
    if args.output.exists():
        raise SystemExit("output_exists")
    result = await builder.build(documents, plan=json.loads(args.plan.read_text("utf-8")) if args.plan else None,
                                 only=set(args.only) if args.only else None,
                                 decided=json.loads(args.decided_terms.read_text("utf-8")) if args.decided_terms else ())
    write_wiki(result, args.output)
    pages = result["pages"].values()
    emit_json({"type": "completed", "topics": len(result["pages"]), "terms": len(result["glossary"]), **{
        name: sum(len(page[name]) for page in pages)
        for name in ("facts", "conflicts", "undecided", "interpretations", "dropped")}})


def main(argv=None):
    parser = argparse.ArgumentParser(description="Build topic wiki pages from extracted documents.")
    parser.add_argument("--document", required=True, type=Path, action="append", help="Extracted Markdown; repeatable. Keep the order when adding documents.")
    parser.add_argument("--work-dir", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--plan", type=Path, help="Reuse this topic plan (JSON) instead of asking for a new one.")
    parser.add_argument("--decided-terms", type=Path, help="Terms people decided (JSON list); the AI cannot change them.")
    parser.add_argument("--plan-only", action="store_true")
    parser.add_argument("--only", action="append", help="Topic key to build; repeatable.")
    add_ai_arguments(parser, default_timeout=1800)
    asyncio.run(execute(parser.parse_args(argv)))


if __name__ == "__main__":
    main()
