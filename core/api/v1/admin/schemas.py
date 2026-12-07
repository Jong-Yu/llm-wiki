"""관리자 영역과 배정 요청의 요청 본문이다. 모든 쓰기는 읽은 정책 판본을 함께 보낸다."""

from typing import Literal
from pydantic import Field
from core.api.schemas import Model

Revision = Field(pattern=r"^[0-9a-f]{64}$")
WorkspaceId = Field(pattern=r"^[a-z][a-z0-9_-]{0,63}$")
UserId = Field(min_length=1, max_length=64, pattern=r"^[a-z][a-z0-9_-]{0,63}$")
Permission = Literal["read", "source_write", "write", "ontology_write", "ontology_review", "ontology_policy",
                     "conversation_write", "result_write", "comparison_write"]


class CreateWorkspace(Model):
    expected_revision: str = Revision
    workspace_id: str = WorkspaceId
    display_name: str = Field(min_length=1, max_length=160)


class RenameWorkspace(Model):
    expected_revision: str = Revision
    display_name: str = Field(min_length=1, max_length=160)


class SetMembership(Model):
    expected_revision: str = Revision
    user_id: str = UserId
    workspace_id: str = WorkspaceId
    permissions: list[Permission] = Field(min_length=1, max_length=9)


class RemoveMembership(Model):
    expected_revision: str = Revision
    user_id: str = UserId
    workspace_id: str = WorkspaceId


class HistoryQuery(Model):
    workspace_id: str | None = Field(None, pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    user_id: str | None = Field(None, pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    limit: int = Field(50, ge=1, le=200, strict=False)


class AccessRequest(Model):
    note: str = Field("", max_length=500)
