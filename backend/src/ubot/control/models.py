from __future__ import annotations

import math
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator


def validate_pg_json_value(value: Any) -> Any:
    """Reject NUL bytes, lone surrogates, and non-finite floats incompatible with PostgreSQL."""
    if isinstance(value, str):
        if "\x00" in value:
            raise ValueError("NUL byte (\\u0000) is not allowed")
        try:
            value.encode("utf-8")
        except UnicodeEncodeError as exc:
            raise ValueError("Invalid UTF-8 surrogate character is not allowed") from exc
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("Non-finite float values (NaN, Infinity) are not allowed")
        return value
    if isinstance(value, dict):
        for key, item in value.items():
            validate_pg_json_value(key)
            validate_pg_json_value(item)
        return value
    if isinstance(value, list):
        for item in value:
            validate_pg_json_value(item)
        return value
    return value


class RiskLevel(StrEnum):
    READ = "read"
    WRITE_CONFIRM = "write_confirm"
    WRITE_LOCKED = "write_locked"


class PolicyVerdict(StrEnum):
    ALLOW = "ALLOW"
    REQUIRE_APPROVAL = "REQUIRE_APPROVAL"
    DENY = "DENY"


class ApprovalStatus(StrEnum):
    PENDING = "PENDING"
    APPROVED = "APPROVED"
    TOKEN_ISSUED = "TOKEN_ISSUED"
    REJECTED = "REJECTED"
    EXPIRED = "EXPIRED"
    REVOKED = "REVOKED"


class ActorRole(StrEnum):
    ADMIN = "admin"
    OPERATOR = "operator"
    VIEWER = "viewer"


class SkillRole(StrEnum):
    EXECUTOR = "executor"
    APPROVER = "approver"
    VERIFIER = "verifier"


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
    plugin_id: str = Field(min_length=1, max_length=64)
    tool_name: str = Field(min_length=1, max_length=128)
    arguments: dict[str, Any] = Field(default_factory=dict)
    delegation_chain: list[str] = Field(default_factory=list)

    @field_validator("actor_id", "plugin_id", "tool_name", "arguments", "delegation_chain")
    @classmethod
    def _validate_pg_safe_fields(cls, value: Any) -> Any:
        return validate_pg_json_value(value)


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


class AuditTraceSummary(BaseModel):
    trace_id: str
    span_count: int
    planes: list[AuditPlane]
    actor_ids: list[str]
    actions: list[str]
    plugin_id: str | None = None
    tool_name: str | None = None
    skill_id: str | None = None
    latest_status: AuditStatus
    has_denied_or_failed: bool
    started_at: datetime
    ended_at: datetime


class ApprovalRecord(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid4()))
    trace_id: str
    intent_id: str
    intent_sha256: str
    actor_id: str
    plugin_id: str
    tool_name: str
    arguments_json: dict[str, Any] = Field(default_factory=dict)
    risk_level: RiskLevel
    risk_summary: str | None = None
    status: ApprovalStatus = ApprovalStatus.PENDING
    approved_by: str | None = None
    reject_reason: str | None = None
    window_start: datetime | None = None
    window_end: datetime | None = None
    expires_at: datetime
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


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
