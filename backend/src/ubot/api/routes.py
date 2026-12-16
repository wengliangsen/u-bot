from __future__ import annotations

import asyncio
from typing import Annotated, Any
from uuid import uuid4

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from ubot.api.auth import (
    Actor,
    create_access_token,
    require_role,
    verify_password,
)
from ubot.control.errors import SecurityError
from ubot.control.models import (
    ActionIntent,
    ActorRole,
    AuditPlane,
    AuditSpan,
    AuditStatus,
    PolicyVerdict,
)
from ubot.db.engine import check_db_health

router = APIRouter(prefix="/api/v1")


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1)


class LoginResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    actor_id: str
    username: str
    role: ActorRole


class ExecuteIntentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    plugin_id: str = Field(min_length=1, max_length=64)
    tool_name: str = Field(min_length=1, max_length=128)
    arguments: dict[str, Any] = Field(default_factory=dict)
    trace_id: str | None = None


class ExecuteIntentResponse(BaseModel):
    trace_id: str
    intent_id: str
    intent_sha256: str
    actor_id: str
    verdict: str
    risk_level: str
    output: dict[str, Any]


@router.get("/health")
async def health_check(request: Request) -> dict[str, str]:
    db_ok = await check_db_health(request.app.state.container.engine)
    return {"status": "ok" if db_ok else "degraded", "database": "ok" if db_ok else "error"}


@router.post("/auth/login", response_model=LoginResponse)
async def login(body: LoginRequest, request: Request) -> LoginResponse:
    container = request.app.state.container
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


@router.get("/plugins")
async def list_plugins(
    request: Request,
    _actor: Annotated[Actor, Depends(require_role(ActorRole.VIEWER))],
) -> dict[str, Any]:
    plugins = request.app.state.container.plugin_host.list_plugins()
    return {
        "plugins": [
            {
                "id": plugin.id,
                "name": plugin.name,
                "version": plugin.version,
                "description": plugin.description,
                "sha256": plugin.sha256,
                "verified": plugin.verified,
                "permissions": plugin.permissions.model_dump(mode="json"),
                "tools": [
                    {
                        "name": tool.name,
                        "entrypoint": tool.entrypoint,
                        "risk_level": tool.risk_level.value,
                        "timeout_sec": tool.timeout_sec,
                    }
                    for tool in plugin.tools
                ],
            }
            for plugin in plugins
        ]
    }


@router.post("/intents/execute", response_model=ExecuteIntentResponse)
async def execute_intent(
    body: ExecuteIntentRequest,
    request: Request,
    actor: Annotated[Actor, Depends(require_role(ActorRole.OPERATOR))],
) -> ExecuteIntentResponse:
    container = request.app.state.container
    trace_id = body.trace_id or str(uuid4())
    request.state.trace_id = trace_id

    intent = ActionIntent(
        trace_id=trace_id,
        actor_id=actor.actor_id,
        plugin_id=body.plugin_id,
        tool_name=body.tool_name,
        arguments=body.arguments,
    )
    await container.audit_repo.append(
        AuditSpan(
            trace_id=intent.trace_id,
            plane=AuditPlane.DECISION,
            action="intent.submit",
            actor_id=intent.actor_id,
            plugin_id=intent.plugin_id,
            tool_name=intent.tool_name,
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
        verdict=decision.verdict.value,
        risk_level=decision.risk_level.value,
        output=output,
    )
