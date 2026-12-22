from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from ubot.agents.approver import ApproverAgent
from ubot.agents.model_router import ModelRouter
from ubot.agents.orchestrator import Orchestrator
from ubot.agents.skill_registry import SkillRegistry, filter_plugins_by_roots
from ubot.api.auth import hash_password
from ubot.api.routes import router as api_v1_router
from ubot.config import Settings, load_settings
from ubot.container import AppContainer
from ubot.control.approvals import ApprovalService
from ubot.control.errors import SecurityError
from ubot.control.kill_switch import KillSwitchService
from ubot.control.models import ActorRole
from ubot.control.policy import PolicyEngine
from ubot.control.redactor import Redactor
from ubot.control.tokens import ExecutionTokenService
from ubot.db.engine import (
    configure_windows_event_loop,
    create_db_engine,
    create_session_factory,
)
from ubot.db.repositories import (
    PostgresApprovalRepository,
    PostgresAuditSpanRepository,
    PostgresExecutionTokenRepository,
    PostgresSecretRepository,
    PostgresSystemFlagRepository,
    PostgresUserRepository,
)
from ubot.execution.plugin_host import PluginHost
from ubot.execution.tool_bus import ToolBus
from ubot.execution.vault import SecretVault

configure_windows_event_loop()


def create_app(settings: Settings | None = None) -> FastAPI:
    resolved_settings = settings if settings is not None else load_settings()

    plugin_host = PluginHost()
    plugin_host.load_from_directories(
        resolved_settings.resolve_plugin_dirs(),
        resolved_settings.security.allowed_plugins,
    )

    engine = create_db_engine(resolved_settings.database_url)
    session_factory = create_session_factory(engine)
    redactor = Redactor()
    user_repo = PostgresUserRepository(session_factory)
    token_repo = PostgresExecutionTokenRepository(session_factory)
    audit_repo = PostgresAuditSpanRepository(session_factory, redactor=redactor)
    skill_sources = resolved_settings.resolve_skill_sources()
    skill_registry = SkillRegistry(
        controlled_dirs=skill_sources.controlled_dirs,
        loaded_plugins=filter_plugins_by_roots(
            plugin_host.list_plugins(),
            skill_sources.audited_plugin_roots,
        ),
        enable_user_home_skills=skill_sources.enable_user_home_skills,
        audit_repo=audit_repo,
    )
    model_router = ModelRouter(
        settings=resolved_settings.model_router,
        audit_repo=audit_repo,
        redactor=redactor,
    )
    orchestrator = Orchestrator(
        model_router=model_router,
        skill_registry=skill_registry,
        audit_repo=audit_repo,
    )
    approval_repo = PostgresApprovalRepository(session_factory)
    secret_repo = PostgresSecretRepository(session_factory)
    flag_repo = PostgresSystemFlagRepository(session_factory)
    secret_vault = SecretVault(
        secret_repo=secret_repo,
        master_key=resolved_settings.vault_key,
    )
    kill_switch = KillSwitchService(
        flag_repo=flag_repo,
        audit_repo=audit_repo,
        redactor=redactor,
    )
    token_service = ExecutionTokenService(
        hmac_secret=resolved_settings.hmac_secret,
        token_repo=token_repo,
        default_ttl_sec=resolved_settings.security.token_ttl_sec,
    )
    approver_agent = ApproverAgent()
    approval_service = ApprovalService(
        approval_repo=approval_repo,
        token_service=token_service,
        audit_repo=audit_repo,
        default_ttl_sec=resolved_settings.security.approval_ttl_sec,
        redactor=redactor,
        kill_switch=kill_switch,
    )
    policy_engine = PolicyEngine(
        plugin_host=plugin_host,
        token_service=token_service,
        audit_repo=audit_repo,
        approval_service=approval_service,
        kill_switch=kill_switch,
    )
    tool_bus = ToolBus(
        plugin_host=plugin_host,
        token_service=token_service,
        token_repo=token_repo,
        audit_repo=audit_repo,
        secret_vault=secret_vault,
        redactor=redactor,
        kill_switch=kill_switch,
    )
    container = AppContainer(
        settings=resolved_settings,
        engine=engine,
        user_repo=user_repo,
        token_repo=token_repo,
        audit_repo=audit_repo,
        approval_repo=approval_repo,
        secret_repo=secret_repo,
        flag_repo=flag_repo,
        plugin_host=plugin_host,
        skill_registry=skill_registry,
        model_router=model_router,
        orchestrator=orchestrator,
        redactor=redactor,
        secret_vault=secret_vault,
        kill_switch=kill_switch,
        token_service=token_service,
        approver_agent=approver_agent,
        approval_service=approval_service,
        policy_engine=policy_engine,
        tool_bus=tool_bus,
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if resolved_settings.admin_password:
            existing_admin = await user_repo.get_by_username("admin")
            if existing_admin is None:
                pw_hash = await asyncio.to_thread(hash_password, resolved_settings.admin_password)
                await user_repo.ensure_user(
                    username="admin",
                    password_hash=pw_hash,
                    role=ActorRole.ADMIN,
                )
        try:
            yield
        finally:
            await engine.dispose()

    app = FastAPI(title="u-bot Ops Core", version="0.1.0", lifespan=lifespan)
    app.state.container = container

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.exception_handler(SecurityError)
    async def _handle_security_error(request: Request, exc: SecurityError) -> JSONResponse:
        trace_id = exc.trace_id or getattr(request.state, "trace_id", None) or str(uuid4())
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error_code": exc.error_code,
                "message": exc.message,
                "trace_id": trace_id,
            },
        )

    @app.exception_handler(RequestValidationError)
    async def _handle_validation_error(
        request: Request,
        exc: RequestValidationError,
    ) -> JSONResponse:
        trace_id = getattr(request.state, "trace_id", None) or str(uuid4())
        return JSONResponse(
            status_code=422,
            content={
                "error_code": "VALIDATION_ERROR",
                "message": str(exc.errors()[0].get("msg", "Invalid request payload"))
                if exc.errors()
                else "Invalid request payload",
                "trace_id": trace_id,
            },
        )

    app.include_router(api_v1_router)
    return app


def run_dev_server() -> None:
    import sys

    import uvicorn

    config = uvicorn.Config(
        "ubot.main:create_app",
        factory=True,
        host="127.0.0.1",
        port=8000,
    )
    server = uvicorn.Server(config)
    if sys.platform == "win32":
        with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
            runner.run(server.serve())
    else:
        asyncio.run(server.serve())


if __name__ == "__main__":
    run_dev_server()

