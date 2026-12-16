from __future__ import annotations

from ubot.control.hashing import compute_intent_sha256
from ubot.control.models import (
    ActionIntent,
    AuditPlane,
    AuditSpan,
    AuditStatus,
    PolicyDecision,
    PolicyVerdict,
    RiskLevel,
)
from ubot.control.tokens import ExecutionTokenService
from ubot.db.repositories import AuditSpanRepository
from ubot.execution.plugin_host import PluginHost


class PolicyEngine:
    def __init__(
        self,
        *,
        plugin_host: PluginHost,
        token_service: ExecutionTokenService,
        audit_repo: AuditSpanRepository,
    ) -> None:
        self._plugin_host = plugin_host
        self._token_service = token_service
        self._audit_repo = audit_repo

    async def evaluate(self, intent: ActionIntent) -> PolicyDecision:
        intent_sha256 = compute_intent_sha256(intent)
        tool = self._plugin_host.get_tool(intent.plugin_id, intent.tool_name)
        if tool is None:
            await self._audit_repo.append(
                AuditSpan(
                    trace_id=intent.trace_id,
                    plane=AuditPlane.CONTROL,
                    action="policy.evaluate",
                    actor_id=intent.actor_id,
                    plugin_id=intent.plugin_id,
                    tool_name=intent.tool_name,
                    status=AuditStatus.DENIED,
                    payload_json={
                        "reason_code": "TOOL_NOT_FOUND",
                        "intent_sha256": intent_sha256,
                    },
                )
            )
            return PolicyDecision(
                verdict=PolicyVerdict.DENY,
                risk_level=RiskLevel.WRITE_CONFIRM,
                reason_code="TOOL_NOT_FOUND",
                intent_sha256=intent_sha256,
            )

        if tool.risk_level is RiskLevel.READ:
            token_str, claims = await self._token_service.issue(
                intent,
                intent_sha256=intent_sha256,
            )
            await self._audit_repo.append(
                AuditSpan(
                    trace_id=intent.trace_id,
                    plane=AuditPlane.CONTROL,
                    action="policy.evaluate",
                    actor_id=intent.actor_id,
                    plugin_id=intent.plugin_id,
                    tool_name=intent.tool_name,
                    status=AuditStatus.COMPLETED,
                    payload_json={
                        "verdict": PolicyVerdict.ALLOW.value,
                        "risk_level": tool.risk_level.value,
                        "intent_sha256": intent_sha256,
                        "jti": claims.jti,
                    },
                )
            )
            return PolicyDecision(
                verdict=PolicyVerdict.ALLOW,
                risk_level=tool.risk_level,
                reason_code="OK",
                intent_sha256=intent_sha256,
                execution_token=token_str,
            )

        await self._audit_repo.append(
            AuditSpan(
                trace_id=intent.trace_id,
                plane=AuditPlane.CONTROL,
                action="policy.evaluate",
                actor_id=intent.actor_id,
                plugin_id=intent.plugin_id,
                tool_name=intent.tool_name,
                status=AuditStatus.DENIED,
                payload_json={
                    "verdict": PolicyVerdict.DENY.value,
                    "risk_level": tool.risk_level.value,
                    "reason_code": "WRITE_APPROVAL_REQUIRED",
                    "intent_sha256": intent_sha256,
                },
            )
        )
        return PolicyDecision(
            verdict=PolicyVerdict.DENY,
            risk_level=tool.risk_level,
            reason_code="WRITE_APPROVAL_REQUIRED",
            intent_sha256=intent_sha256,
        )
