"""저장소 시험이 함께 쓰는 준비 코드. 제품에서는 사용하지 않는다."""

from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi.testclient import TestClient
from core.modules.access.policy import AccessPolicy
from core.runtime.application import create_application
from core.tests.poc_access.fixtures import grant_test_membership
from tools.initialize_server import initialize_new_server


def signed_in_server(case, name):
    """새 서버에 가입하고 소속을 준 사용자의 client·headers·prefix를 시험에 채운다."""
    folder = TemporaryDirectory()
    case.addCleanup(folder.cleanup)
    paths = initialize_new_server(Path(folder.name).resolve() / "server")
    case.config = Path(paths["access_config"])
    case.policy = AccessPolicy(case.config, Path(paths["tenant_root"]))
    case.client = case.enterContext(TestClient(create_application(case.policy), base_url="http://127.0.0.1:8766"))
    response = case.client.post("/api/v1/auth/signup", json={"name": name})
    case.assertEqual(response.status_code, 200, response.text)
    case.user = grant_test_membership(case.policy, response.json()["data"])
    case.headers = {"Authorization": "Bearer " + case.user["token"]}
    case.prefix = "/api/v1/tenants/" + case.user["default_tenant"]


def canonical_files(root):
    """다시 만들 수 있는 조회 색인(_index)만 빼고 자료 폴더의 모든 파일을 바이트까지 모은다."""
    return {path.relative_to(root).as_posix(): path.read_bytes() for path in root.rglob("*")
            if path.is_file() and path.relative_to(root).parts[0] != "_index"}
