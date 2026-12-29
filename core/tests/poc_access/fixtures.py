"""격리된 업무 시험에 필요한 소속을 가입과 별개로 준비한다. 제품에서는 사용하지 않는다."""

import json

from core.common.json_codec import canonical_json_bytes
from core.modules.access.auth import _publish, initialize_auth
from core.modules.access.policy import _PERMISSIONS, AccessPolicy
from core.modules.extraction_rules.publish import publish
from core.modules.extraction_rules.store import RulesetRegistry
from core.modules.ontology.submission import build_submission_schema


def grant_test_membership_for_user(policy, user_id, *, tenant="sdv-platform"):
    """비밀값 없이 임시 정책의 기존 사용자에게 업무 시험 소속을 명시 부여한다."""
    (policy.tenant_root / tenant).mkdir(exist_ok=True)
    value, _ = policy._load()
    value["tenants"].setdefault(tenant, {"display_name": "테스트 작업 공간",
        "profiles": {"default": {"domain": None, "viewpoint": None}}})
    value["users"][user_id]["memberships"][tenant] = {
        "permissions": sorted(_PERMISSIONS), "profiles": ["default"], "default_profile": "default"}
    value["users"][user_id]["default_tenant"] = tenant
    policy._validate_policy(value)
    _publish(policy.config_path, canonical_json_bytes(value), replace=True)


def grant_test_membership(policy, user, *, tenant="sdv-platform"):
    """업무 시험 소속을 명시 부여하고 토큰 소유자의 최신 인증 DTO를 반환한다."""
    grant_test_membership_for_user(policy, user["user_id"], tenant=tenant)
    return {"token": user["token"], **policy.describe(user["token"])}


def isolated_workspace(root, name):
    """빈 자료 폴더와 정책을 만들고 소속이 있는 사용자 한 명을 준비한다. (정책, 인증, 사용자)를 준다."""
    (root / "data").mkdir()
    (root / "tenancy").mkdir()
    config = root / "tenancy/policy.json"
    config.write_text(json.dumps({"version": 1, "tenants": {}, "users": {}}))
    policy = AccessPolicy(config, root / "data")
    auth = initialize_auth(policy)
    return policy, auth, grant_test_membership(policy, auth.signup(name))


def common_rules(root, tenant):
    """common/v1 규약을 발행하고 tenant에 허용한 레지스트리. 정책은 root의 rules-policy.json에 둔다."""
    schema = build_submission_schema()
    publish(root / "rules", tenant_root=root / "data", ruleset_id="common", ruleset_version="v1",
            reason="isolated test ruleset", schema=schema, expected_schema=schema)
    release = {"ruleset_id": "common", "ruleset_version": "v1"}
    policy_path = root / "rules-policy.json"
    policy_path.write_text(json.dumps({"version": 1, "tenants": {
        tenant: {"default": release, "allowed": [release], "revoked": []}}}))
    return RulesetRegistry(root / "rules", policy_path, root / "data", expected_schema=schema)
