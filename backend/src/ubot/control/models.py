from __future__ import annotations

from datetime import UTC, datetime
from enum import StrEnum
from typing import Any
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field


class RiskLevel(StrEnum):
    READ = "read"
    WRITE_CONFIRM = "write_confirm"
    WRITE_LOCKED = "write_locked"


class PolicyVerdict(StrEnum):
    ALLOW = "ALLOW"
    REQUIRE_APPROVAL = "REQUIRE_APPROVAL"
    DENY = "DENY"


class ActorRole(StrEnum):
    ADMIN = "admin"
    OPERATOR = "operator"
    VIEWER = "viewer"


class AuditPlane(StrEnum):
    DECISION = "decision"
    CONTROL = "control"
    EXECUTION = "execution"


class AuditStatus(StrEnum):
    STARTED = "STARTED"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"
    DENIED = "DENIED"


class ActionIntent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    intent_id: str = Field(default_factory=lambda: str(uuid4()))
    trace_id: str = Field(default_factory=lambda: str(uuid4()))
    actor_id: str
    plugin_id: str
    tool_name: str
    arguments: dict[str, Any] = Field(default_factory=dict)
    delegation_chain: list[str] = Field(default_factory=list)


class PolicyDecision(BaseModel):
    verdict: PolicyVerdict
    risk_level: RiskLevel
    reason_code: str
    intent_sha256: str
    approval_id: str | None = None
    execution_token: str | None = None
    risk_summary: str | None = None


class ExecutionTokenClaims(BaseModel):
    jti: str
    intent_sha256: str
    actor_id: str
    plugin_id: str
    tool_name: str
    iat: int
    exp: int


class AuditSpan(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid4()))
    trace_id: str
    parent_span_id: str | None = None
    plane: AuditPlane
    action: str
    actor_id: str
    plugin_id: str | None = None
    tool_name: str | None = None
    skill_id: str | None = None
    status: AuditStatus
    payload_json: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))

    @classmethod
    def for_intent(
        cls,
        intent: ActionIntent,
        *,
        plane: AuditPlane,
        action: str,
        status: AuditStatus,
        payload_json: dict[str, Any] | None = None,
        parent_span_id: str | None = None,
    ) -> AuditSpan:
        return cls(
            trace_id=intent.trace_id,
            parent_span_id=parent_span_id,
            plane=plane,
            action=action,
            actor_id=intent.actor_id,
            plugin_id=intent.plugin_id,
            tool_name=intent.tool_name,
            status=status,
            payload_json=payload_json if payload_json is not None else {},
        )


class UserRecord(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid4()))
    username: str
    password_hash: str
    role: ActorRole
    is_active: bool = True
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))

    @property
    def actor_id(self) -> str:
        return f"user:{self.username}"
