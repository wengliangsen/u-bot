from __future__ import annotations

from dataclasses import dataclass

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncEngine

from ubot.agents.approver import ApproverAgent
from ubot.agents.model_router import ModelRouter
from ubot.agents.orchestrator import Orchestrator
from ubot.agents.skill_registry import SkillRegistry
from ubot.config import Settings
from ubot.control.approvals import ApprovalService
from ubot.control.kill_switch import KillSwitchService
from ubot.control.policy import PolicyEngine
from ubot.control.redactor import Redactor
from ubot.control.tokens import ExecutionTokenService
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


@dataclass
class AppContainer:
    settings: Settings
    engine: AsyncEngine
    user_repo: PostgresUserRepository
    token_repo: PostgresExecutionTokenRepository
    audit_repo: PostgresAuditSpanRepository
    approval_repo: PostgresApprovalRepository
    secret_repo: PostgresSecretRepository
    flag_repo: PostgresSystemFlagRepository
    plugin_host: PluginHost
    skill_registry: SkillRegistry
    model_router: ModelRouter
    orchestrator: Orchestrator
    redactor: Redactor
    secret_vault: SecretVault
    kill_switch: KillSwitchService
    token_service: ExecutionTokenService
    approver_agent: ApproverAgent
    approval_service: ApprovalService
    policy_engine: PolicyEngine
    tool_bus: ToolBus


def get_container(request: Request) -> AppContainer:
    container: AppContainer = request.app.state.container
    return container
