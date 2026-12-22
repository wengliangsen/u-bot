from __future__ import annotations

import asyncio
from datetime import datetime
from typing import Annotated, Any
from uuid import uuid4

from fastapi import APIRouter, Depends, Path, Query, Request
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from ubot.agents.orchestrator import ToolDescriptor
from ubot.agents.skill_registry import (
    SkillDetail,
    SkillIndexEntry,
    SkillReference,
    is_valid_skill_id,
)
from ubot.api.auth import (
    Actor,
    create_access_token,
    require_role,
    verify_password,
)
from ubot.container import AppContainer, get_container
from ubot.control.errors import SecurityError
from ubot.control.kill_switch import KILL_SWITCH_ACTIVE_CODE, KillSwitchState
from ubot.control.models import (
    ActionIntent,
    ActorRole,
    ApprovalRecord,
    ApprovalStatus,
    AuditPlane,
    AuditSpan,
    AuditStatus,
    AuditTraceSummary,
    PolicyVerdict,
    RiskLevel,
    SkillRole,
    validate_pg_json_value,
)
from ubot.control.redactor import Redactor
from ubot.db.engine import check_db_health
from ubot.execution.plugin_host import LoadedPlugin, PluginPermissions

router = APIRouter(prefix="/api/v1")

def _validate_optional_pg_safe(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = str(validate_pg_json_value(value)).strip()
    return cleaned or None


PgSafePathId = Annotated[str, Path(min_length=1), AfterValidator(validate_pg_json_value)]
PgSafeOptionalActorId = Annotated[
    str | None,
    Query(min_length=1, max_length=128),
    AfterValidator(_validate_optional_pg_safe),
]


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1)

    @field_validator("username", "password")
    @classmethod
    def _validate_no_nul(cls, value: str) -> str:
        return str(validate_pg_json_value(value))


class LoginResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    actor_id: str
    username: str
    role: ActorRole


class PluginToolSummary(BaseModel):
    name: str
    entrypoint: str
    risk_level: RiskLevel
    timeout_sec: int


class PluginSummary(BaseModel):
    id: str
    name: str
    version: str
    description: str
    sha256: str
    verified: bool
    permissions: PluginPermissions
    tools: list[PluginToolSummary]

    @classmethod
    def from_loaded(cls, plugin: LoadedPlugin) -> PluginSummary:
        return cls(
            id=plugin.id,
            name=plugin.name,
            version=plugin.version,
            description=plugin.description,
            sha256=plugin.sha256,
            verified=plugin.verified,
            permissions=plugin.permissions,
            tools=[
                PluginToolSummary(
                    name=tool.name,
                    entrypoint=tool.entrypoint,
                    risk_level=tool.risk_level,
                    timeout_sec=tool.timeout_sec,
                )
                for tool in plugin.tools
            ],
        )


class PluginListResponse(BaseModel):
    plugins: list[PluginSummary]


class SkillListResponse(BaseModel):
    skills: list[SkillIndexEntry]


class ExecuteIntentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    plugin_id: str | None = Field(default=None, min_length=1, max_length=64)
    tool_name: str | None = Field(default=None, min_length=1, max_length=128)
    arguments: dict[str, Any] = Field(default_factory=dict)
    prompt: str | None = Field(default=None, min_length=1, max_length=4000)
    skill_id: str | None = Field(default=None, min_length=1, max_length=128)

    @field_validator("plugin_id", "tool_name", "arguments", "prompt", "skill_id")
    @classmethod
    def _validate_pg_safe_payload(cls, value: Any) -> Any:
        return validate_pg_json_value(value)

    @model_validator(mode="after")
    def _validate_mode(self) -> ExecuteIntentRequest:
        has_direct = self.plugin_id is not None or self.tool_name is not None
        has_prompt = self.prompt is not None
        if has_direct and has_prompt:
            raise ValueError("Provide either (plugin_id, tool_name) or prompt, not both")
        if has_prompt:
            assert self.prompt is not None
            if not self.prompt.strip():
                raise ValueError("prompt must not be blank")
            if self.arguments:
                raise ValueError("arguments cannot be combined with prompt mode")
            return self
        if self.plugin_id is None or self.tool_name is None:
            raise ValueError("Both plugin_id and tool_name are required when prompt is omitted")
        if self.skill_id is not None:
            raise ValueError("skill_id can only be specified with prompt mode")
        return self


class ExecuteIntentResponse(BaseModel):
    trace_id: str
    intent_id: str
    intent_sha256: str
    actor_id: str
    verdict: PolicyVerdict
    risk_level: RiskLevel
    output: dict[str, Any]


class PendingApprovalResponse(BaseModel):
    status: str = "APPROVAL_REQUIRED"
    trace_id: str
    intent_id: str
    intent_sha256: str
    actor_id: str
    verdict: PolicyVerdict
    risk_level: RiskLevel
    approval_id: str
    risk_summary: str | None = None


class ApprovalSummary(BaseModel):
    id: str
    trace_id: str
    intent_id: str
    intent_sha256: str
    actor_id: str
    plugin_id: str
    tool_name: str
    arguments: dict[str, Any]
    risk_level: RiskLevel
    risk_summary: str | None = None
    status: ApprovalStatus
    approved_by: str | None = None
    reject_reason: str | None = None
    window_start: datetime | None = None
    window_end: datetime | None = None
    expires_at: datetime
    created_at: datetime
    updated_at: datetime

    @classmethod
    def from_record(
        cls,
        record: ApprovalRecord,
        *,
        redactor: Redactor | None = None,
    ) -> ApprovalSummary:
        safe_args = (
            redactor.redact(record.arguments_json)
            if redactor is not None
            else record.arguments_json
        )
        safe_risk_summary = (
            redactor.redact_text(record.risk_summary)
            if redactor is not None and record.risk_summary is not None
            else record.risk_summary
        )
        safe_reject_reason = (
            redactor.redact_text(record.reject_reason)
            if redactor is not None and record.reject_reason is not None
            else record.reject_reason
        )
        return cls(
            id=record.id,
            trace_id=record.trace_id,
            intent_id=record.intent_id,
            intent_sha256=record.intent_sha256,
            actor_id=record.actor_id,
            plugin_id=record.plugin_id,
            tool_name=record.tool_name,
            arguments=safe_args,
            risk_level=record.risk_level,
            risk_summary=safe_risk_summary,
            status=record.status,
            approved_by=record.approved_by,
            reject_reason=safe_reject_reason,
            window_start=record.window_start,
            window_end=record.window_end,
            expires_at=record.expires_at,
            created_at=record.created_at,
            updated_at=record.updated_at,
        )


class ApprovalListResponse(BaseModel):
    approvals: list[ApprovalSummary]


class ApproveExecutionResponse(BaseModel):
    approval: ApprovalSummary
    trace_id: str
    intent_sha256: str
    output: dict[str, Any]


def _clean_non_blank_reason(value: str, label: str) -> str:
    cleaned = str(validate_pg_json_value(value)).strip()
    if not cleaned:
        raise ValueError(f"{label} must not be blank")
    return cleaned


class RejectApprovalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=1, max_length=500)

    @field_validator("reason")
    @classmethod
    def _validate_reason(cls, value: str) -> str:
        return _clean_non_blank_reason(value, "Rejection reason")


class RejectApprovalResponse(BaseModel):
    approval: ApprovalSummary


class AuditTraceListResponse(BaseModel):
    traces: list[AuditTraceSummary]
    page: int
    page_size: int
    total: int
    has_next: bool


class AuditTraceDetailResponse(BaseModel):
    trace_id: str
    span_count: int
    planes: list[AuditPlane]
    started_at: datetime
    ended_at: datetime
    spans: list[AuditSpan]


class UpdateKillSwitchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    active: bool
    reason: str = Field(min_length=1, max_length=500)

    @field_validator("reason")
    @classmethod
    def _validate_reason(cls, value: str) -> str:
        return _clean_non_blank_reason(value, "KillSwitch reason")


@router.get("/health")
async def health_check(
    container: Annotated[AppContainer, Depends(get_container)],
) -> dict[str, str]:
    db_ok = await check_db_health(container.engine)
    return {"status": "ok" if db_ok else "degraded", "database": "ok" if db_ok else "error"}


@router.post("/auth/login", response_model=LoginResponse)
async def login(
    body: LoginRequest,
    container: Annotated[AppContainer, Depends(get_container)],
) -> LoginResponse:
    user = await container.user_repo.get_by_username(body.username)
    if user is None or not user.is_active:
        raise SecurityError("UNAUTHORIZED", "Invalid username or password", status_code=401)

    valid = await asyncio.to_thread(verify_password, user.password_hash, body.password)
    if not valid:
        raise SecurityError("UNAUTHORIZED", "Invalid username or password", status_code=401)

    access_token = create_access_token(
        user,
        jwt_secret=container.settings.jwt_secret,
        ttl_sec=container.settings.jwt_ttl_sec,
    )
    return LoginResponse(
        access_token=access_token,
        actor_id=user.actor_id,
        username=user.username,
        role=user.role,
    )


@router.get("/plugins", response_model=PluginListResponse)
async def list_plugins(
    container: Annotated[AppContainer, Depends(get_container)],
    _actor: Annotated[Actor, Depends(require_role(ActorRole.VIEWER))],
) -> PluginListResponse:
    plugins = container.plugin_host.list_plugins()
    return PluginListResponse(plugins=[PluginSummary.from_loaded(p) for p in plugins])


@router.get("/skills", response_model=SkillListResponse)
async def list_skills(
    container: Annotated[AppContainer, Depends(get_container)],
    _actor: Annotated[Actor, Depends(require_role(ActorRole.VIEWER))],
    role: Annotated[SkillRole | None, Query()] = None,
) -> SkillListResponse:
    return SkillListResponse(skills=container.skill_registry.list_skills(role=role))


@router.get("/skills/", include_in_schema=False)
async def redirect_skills_trailing_slash(request: Request) -> RedirectResponse:
    query = f"?{request.url.query}" if request.url.query else ""
    return RedirectResponse(url=f"/api/v1/skills{query}", status_code=307)


@router.get("/skills/{skill_id}/references", response_model=SkillReference)
async def get_skill_reference(
    skill_id: Annotated[str, Path(min_length=1)],
    path: Annotated[str, Query(min_length=1)],
    request: Request,
    container: Annotated[AppContainer, Depends(get_container)],
    actor: Annotated[Actor, Depends(require_role(ActorRole.VIEWER))],
) -> SkillReference:
    trace_id = str(uuid4())
    request.state.trace_id = trace_id
    return await container.skill_registry.load_reference(
        skill_id,
        path,
        actor_id=actor.actor_id,
        trace_id=trace_id,
    )


@router.get("/skills/{skill_id:path}", response_model=SkillDetail)
async def get_skill_detail(
    skill_id: Annotated[str, Path(min_length=1)],
    request: Request,
    container: Annotated[AppContainer, Depends(get_container)],
    actor: Annotated[Actor, Depends(require_role(ActorRole.VIEWER))],
) -> SkillDetail | RedirectResponse:
    if skill_id.endswith("/") and is_valid_skill_id(skill_id[:-1]):
        query = f"?{request.url.query}" if request.url.query else ""
        return RedirectResponse(url=f"/api/v1/skills/{skill_id[:-1]}{query}", status_code=307)
    trace_id = str(uuid4())
    request.state.trace_id = trace_id
    return await container.skill_registry.load_skill(
        skill_id,
        actor_id=actor.actor_id,
        trace_id=trace_id,
    )


@router.get("/system/kill-switch", response_model=KillSwitchState)
async def get_kill_switch(
    container: Annotated[AppContainer, Depends(get_container)],
    _actor: Annotated[Actor, Depends(require_role(ActorRole.VIEWER))],
) -> KillSwitchState:
    return await container.kill_switch.get_state()


@router.put("/system/kill-switch", response_model=KillSwitchState)
async def update_kill_switch(
    body: UpdateKillSwitchRequest,
    request: Request,
    container: Annotated[AppContainer, Depends(get_container)],
    actor: Annotated[Actor, Depends(require_role(ActorRole.ADMIN))],
) -> KillSwitchState:
    trace_id = str(uuid4())
    request.state.trace_id = trace_id
    return await container.kill_switch.set_state(
        active=body.active,
        actor_id=actor.actor_id,
        reason=body.reason,
        trace_id=trace_id,
    )


async def _execute_via_tool_bus(
    container: AppContainer,
    intent: ActionIntent,
    execution_token: str,
) -> dict[str, Any]:
    try:
        return await container.tool_bus.execute(intent, execution_token)
    except ValueError as exc:
        raise SecurityError("INVALID_ARGUMENTS", str(exc), status_code=422) from exc


@router.post("/intents/execute", response_model=ExecuteIntentResponse | PendingApprovalResponse)
async def execute_intent(
    body: ExecuteIntentRequest,
    request: Request,
    container: Annotated[AppContainer, Depends(get_container)],
    actor: Annotated[Actor, Depends(require_role(ActorRole.OPERATOR))],
) -> ExecuteIntentResponse | JSONResponse:
    trace_id = str(uuid4())
    request.state.trace_id = trace_id

    if body.prompt is not None:
        available_tools = [
            ToolDescriptor(plugin_id=plugin.id, tool_name=tool.name)
            for plugin in container.plugin_host.list_plugins()
            for tool in plugin.tools
        ]
        intent = await container.orchestrator.plan_intent(
            prompt=body.prompt,
            actor_id=actor.actor_id,
            trace_id=trace_id,
            skill_id=body.skill_id,
            available_tools=available_tools,
        )
    else:
        assert body.plugin_id is not None and body.tool_name is not None
        intent = ActionIntent(
            trace_id=trace_id,
            actor_id=actor.actor_id,
            plugin_id=body.plugin_id,
            tool_name=body.tool_name,
            arguments=body.arguments,
        )
        await container.audit_repo.append(
            AuditSpan.for_intent(
                intent,
                plane=AuditPlane.DECISION,
                action="intent.submit",
                status=AuditStatus.COMPLETED,
                payload_json={"intent_id": intent.intent_id, "arguments": intent.arguments},
            )
        )

    decision = await container.policy_engine.evaluate(intent)
    if decision.verdict is PolicyVerdict.REQUIRE_APPROVAL and decision.approval_id is not None:
        # Redact sensitive arguments before Decision-Plane ApproverAgent & persisted risk_summary.
        redacted_intent = intent.model_copy(
            update={"arguments": container.redactor.redact(intent.arguments)}
        )
        risk_summary = container.approver_agent.summarize_risk(
            redacted_intent,
            decision.risk_level,
        )
        await container.approval_service.attach_risk_summary(
            decision.approval_id,
            risk_summary=risk_summary,
        )
        pending = PendingApprovalResponse(
            trace_id=intent.trace_id,
            intent_id=intent.intent_id,
            intent_sha256=decision.intent_sha256,
            actor_id=intent.actor_id,
            verdict=decision.verdict,
            risk_level=decision.risk_level,
            approval_id=decision.approval_id,
            risk_summary=risk_summary,
        )
        return JSONResponse(status_code=202, content=pending.model_dump(mode="json"))

    if decision.verdict is PolicyVerdict.DENY and decision.reason_code == KILL_SWITCH_ACTIVE_CODE:
        raise SecurityError(
            KILL_SWITCH_ACTIVE_CODE,
            "Global KillSwitch is active; non-read operations are blocked",
            status_code=503,
        )

    if decision.verdict is not PolicyVerdict.ALLOW or decision.execution_token is None:
        raise SecurityError(
            "POLICY_DENIED",
            f"ActionIntent denied by PolicyEngine: {decision.reason_code}",
            status_code=403,
        )

    output = await _execute_via_tool_bus(container, intent, decision.execution_token)

    return ExecuteIntentResponse(
        trace_id=intent.trace_id,
        intent_id=intent.intent_id,
        intent_sha256=decision.intent_sha256,
        actor_id=intent.actor_id,
        verdict=decision.verdict,
        risk_level=decision.risk_level,
        output=output,
    )


@router.get("/approvals", response_model=ApprovalListResponse)
async def list_approvals(
    container: Annotated[AppContainer, Depends(get_container)],
    _actor: Annotated[Actor, Depends(require_role(ActorRole.VIEWER))],
    status: Annotated[ApprovalStatus | None, Query()] = None,
) -> ApprovalListResponse:
    records = await container.approval_service.list_approvals(status=status)
    return ApprovalListResponse(
        approvals=[
            ApprovalSummary.from_record(record, redactor=container.redactor)
            for record in records
        ]
    )


@router.post("/approvals/{approval_id}/approve", response_model=ApproveExecutionResponse)
async def approve_approval(
    approval_id: PgSafePathId,
    request: Request,
    container: Annotated[AppContainer, Depends(get_container)],
    actor: Annotated[Actor, Depends(require_role(ActorRole.ADMIN))],
) -> ApproveExecutionResponse:
    record, intent, token_str = await container.approval_service.approve_and_issue_token(
        approval_id,
        approver_actor_id=actor.actor_id,
    )
    request.state.trace_id = intent.trace_id
    output = await _execute_via_tool_bus(container, intent, token_str)

    return ApproveExecutionResponse(
        approval=ApprovalSummary.from_record(record, redactor=container.redactor),
        trace_id=intent.trace_id,
        intent_sha256=record.intent_sha256,
        output=output,
    )


@router.post("/approvals/{approval_id}/reject", response_model=RejectApprovalResponse)
async def reject_approval(
    approval_id: PgSafePathId,
    body: RejectApprovalRequest,
    container: Annotated[AppContainer, Depends(get_container)],
    actor: Annotated[Actor, Depends(require_role(ActorRole.ADMIN))],
) -> RejectApprovalResponse:
    record = await container.approval_service.reject(
        approval_id,
        approver_actor_id=actor.actor_id,
        reason=body.reason,
    )
    return RejectApprovalResponse(
        approval=ApprovalSummary.from_record(record, redactor=container.redactor)
    )


@router.get("/audit/traces", response_model=AuditTraceListResponse)
async def list_audit_traces(
    container: Annotated[AppContainer, Depends(get_container)],
    _actor: Annotated[Actor, Depends(require_role(ActorRole.VIEWER))],
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    plane: Annotated[AuditPlane | None, Query()] = None,
    status: Annotated[AuditStatus | None, Query()] = None,
    actor_id: PgSafeOptionalActorId = None,
) -> AuditTraceListResponse:
    traces, total = await container.audit_repo.list_traces(
        page=page,
        page_size=page_size,
        plane=plane,
        status=status,
        actor_id=actor_id,
    )
    return AuditTraceListResponse(
        traces=traces,
        page=page,
        page_size=page_size,
        total=total,
        has_next=(page * page_size) < total,
    )


@router.get("/audit/traces/{trace_id}", response_model=AuditTraceDetailResponse)
async def get_audit_trace_detail(
    trace_id: PgSafePathId,
    container: Annotated[AppContainer, Depends(get_container)],
    _actor: Annotated[Actor, Depends(require_role(ActorRole.VIEWER))],
) -> AuditTraceDetailResponse:
    spans = await container.audit_repo.list_by_trace(trace_id)
    if not spans:
        raise SecurityError(
            "AUDIT_TRACE_NOT_FOUND",
            f"Audit trace '{trace_id}' not found",
            status_code=404,
            trace_id=trace_id,
        )
    present_planes = {span.plane for span in spans}
    plane_order = (AuditPlane.DECISION, AuditPlane.CONTROL, AuditPlane.EXECUTION)
    return AuditTraceDetailResponse(
        trace_id=trace_id,
        span_count=len(spans),
        planes=[p for p in plane_order if p in present_planes],
        started_at=spans[0].created_at,
        ended_at=spans[-1].created_at,
        spans=spans,
    )
