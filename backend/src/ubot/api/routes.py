from __future__ import annotations

import asyncio
from typing import Annotated, Any
from uuid import uuid4

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from ubot.api.auth import (
    Actor,
    create_access_token,
    require_role,
    verify_password,
)
from ubot.container import AppContainer, get_container
from ubot.control.errors import SecurityError
from ubot.control.models import (
    ActionIntent,
    ActorRole,
    AuditPlane,
    AuditSpan,
    AuditStatus,
    PolicyVerdict,
    RiskLevel,
    validate_pg_json_value,
)
from ubot.db.engine import check_db_health
from ubot.execution.plugin_host import LoadedPlugin, PluginPermissions

router = APIRouter(prefix="/api/v1")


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


class ExecuteIntentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    plugin_id: str = Field(min_length=1, max_length=64)
    tool_name: str = Field(min_length=1, max_length=128)
    arguments: dict[str, Any] = Field(default_factory=dict)

    @field_validator("plugin_id", "tool_name", "arguments")
    @classmethod
    def _validate_pg_safe_payload(cls, value: Any) -> Any:
        return validate_pg_json_value(value)


class ExecuteIntentResponse(BaseModel):
    trace_id: str
    intent_id: str
    intent_sha256: str
    actor_id: str
    verdict: PolicyVerdict
    risk_level: RiskLevel
    output: dict[str, Any]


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


@router.post("/intents/execute", response_model=ExecuteIntentResponse)
async def execute_intent(
    body: ExecuteIntentRequest,
    request: Request,
    container: Annotated[AppContainer, Depends(get_container)],
    actor: Annotated[Actor, Depends(require_role(ActorRole.OPERATOR))],
) -> ExecuteIntentResponse:
    trace_id = str(uuid4())
    request.state.trace_id = trace_id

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
    if decision.verdict is not PolicyVerdict.ALLOW or decision.execution_token is None:
        raise SecurityError(
            "POLICY_DENIED",
            f"ActionIntent denied by PolicyEngine: {decision.reason_code}",
            status_code=403,
        )

    try:
        output = await container.tool_bus.execute(intent, decision.execution_token)
    except ValueError as exc:
        raise SecurityError("INVALID_ARGUMENTS", str(exc), status_code=422) from exc

    return ExecuteIntentResponse(
        trace_id=intent.trace_id,
        intent_id=intent.intent_id,
        intent_sha256=decision.intent_sha256,
        actor_id=intent.actor_id,
        verdict=decision.verdict,
        risk_level=decision.risk_level,
        output=output,
    )
