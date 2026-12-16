from __future__ import annotations

from dataclasses import dataclass

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncEngine

from ubot.config import Settings
from ubot.control.policy import PolicyEngine
from ubot.control.tokens import ExecutionTokenService
from ubot.db.repositories import (
    PostgresAuditSpanRepository,
    PostgresExecutionTokenRepository,
    PostgresUserRepository,
)
from ubot.execution.plugin_host import PluginHost
from ubot.execution.tool_bus import ToolBus


@dataclass
class AppContainer:
    settings: Settings
    engine: AsyncEngine
    user_repo: PostgresUserRepository
    token_repo: PostgresExecutionTokenRepository
    audit_repo: PostgresAuditSpanRepository
    plugin_host: PluginHost
    token_service: ExecutionTokenService
    policy_engine: PolicyEngine
    tool_bus: ToolBus


def get_container(request: Request) -> AppContainer:
    container: AppContainer = request.app.state.container
    return container
