"""화면 목록 캡처 전용 서버. 새 임시 폴더에 정책·자료·공통 분석 규약을 만들고 문서 등록 전체 흐름을 허용한다."""

import json
import socket
import sys
from pathlib import Path

import uvicorn
from core.modules.access.policy import AccessPolicy
from core.modules.extraction_rules.publish import publish
from core.modules.extraction_rules.store import RulesetRegistry
from core.runtime.application import create_application
from core.modules.ontology.submission import build_submission_schema
from tools.initialize_server import initialize_new_server

root = Path(sys.argv[1]).resolve()
if root.name != "server" or not root.parent.name.startswith("wiki-screen-catalog-") \
        or root.parent.parent != Path("/private/tmp"):
    raise RuntimeError("Only a new isolated screen catalog server directory is permitted")
config = initialize_new_server(root)
policy = AccessPolicy(config["access_config"], config["tenant_root"])
schema = build_submission_schema()
publish(root / "rules", tenant_root=Path(config["tenant_root"]), ruleset_id="common", ruleset_version="v1",
        reason="screen catalog isolated server", schema=schema, expected_schema=schema)
reference = dict(ruleset_id="common", ruleset_version="v1")
(root / "rules-policy.json").write_text(json.dumps(dict(version=1, tenants={
    tenant: dict(default=reference, allowed=[reference], revoked=[]) for tenant in ("sdv-platform", "product-research")})))
rules = RulesetRegistry(root / "rules", root / "rules-policy.json", Path(config["tenant_root"]), expected_schema=schema)
app = create_application(policy, rulesets=rules)

sock = socket.socket()
sock.bind(("127.0.0.1", 0))
sock.listen(128)
print(f"READY http://127.0.0.1:{sock.getsockname()[1]}", flush=True)
uvicorn.Server(uvicorn.Config(app, log_level="error", access_log=False)).run(sockets=[sock])
