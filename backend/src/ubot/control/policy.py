from __future__ import annotations

from ubot.control.approvals import ApprovalService
from ubot.control.hashing import compute_intent_sha256
from ubot.control.kill_switch import KillSwitchService
from ubot.control.models import (
    ActionIntent,
    ApprovalRecord,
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
    """Pure deterministic Control-Plane policy evaluator (zero Decision-Plane imports)."""

    def __init__(
        self,
        *,
        plugin_host: PluginHost,
        token_service: ExecutionTokenService,
        audit_repo: AuditSpanRepository,
        approval_service: ApprovalService | None = None,
        kill_switch: KillSwitchService | None = None,
    ) -> None:
        self._plugin_host = plugin_host
        self._token_service = token_service
        self._audit_repo = audit_repo
        self._approval_service = approval_service
        self._kill_switch = kill_switch

    async def evaluate(self, intent: ActionIntent) -> PolicyDecision:
        intent_sha256 = compute_intent_sha256(intent)
        tool = self._plugin_host.get_tool(intent.plugin_id, intent.tool_name)
        if tool is None:
            await self._audit_repo.append(
                AuditSpan.for_intent(
                    intent,
                    plane=AuditPlane.CONTROL,
                    action="policy.evaluate",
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
                AuditSpan.for_intent(
                    intent,
                    plane=AuditPlane.CONTROL,
                    action="policy.evaluate",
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

        plugin = self._plugin_host.get_plugin(intent.plugin_id)
        if plugin is None or not plugin.permissions.write_ops:
            await self._audit_repo.append(
                AuditSpan.for_intent(
                    intent,
                    plane=AuditPlane.CONTROL,
                    action="policy.evaluate",
                    status=AuditStatus.DENIED,
                    payload_json={
                        "verdict": PolicyVerdict.DENY.value,
                        "risk_level": tool.risk_level.value,
                        "reason_code": "PLUGIN_WRITE_NOT_PERMITTED",
                        "intent_sha256": intent_sha256,
                    },
                )
            )
            return PolicyDecision(
                verdict=PolicyVerdict.DENY,
                risk_level=tool.risk_level,
                reason_code="PLUGIN_WRITE_NOT_PERMITTED",
                intent_sha256=intent_sha256,
            )

        if self._kill_switch is not None and await self._kill_switch.is_active():
            await self._audit_repo.append(
                AuditSpan.for_intent(
                    intent,
                    plane=AuditPlane.CONTROL,
                    action="policy.evaluate",
                    status=AuditStatus.DENIED,
                    payload_json={
                        "verdict": PolicyVerdict.DENY.value,
                        "risk_level": tool.risk_level.value,
                        "reason_code": "KILL_SWITCH_ACTIVE",
                        "intent_sha256": intent_sha256,
                    },
                )
            )
            return PolicyDecision(
                verdict=PolicyVerdict.DENY,
                risk_level=tool.risk_level,
                reason_code="KILL_SWITCH_ACTIVE",
                intent_sha256=intent_sha256,
            )

        if self._approval_service is not None:

            async def _audit_require_approval(created: ApprovalRecord) -> None:
                await self._audit_repo.append(
                    AuditSpan.for_intent(
                        intent,
                        plane=AuditPlane.CONTROL,
                        action="policy.evaluate",
                        status=AuditStatus.COMPLETED,
                        payload_json={
                            "verdict": PolicyVerdict.REQUIRE_APPROVAL.value,
                            "risk_level": tool.risk_level.value,
                            "reason_code": "WRITE_APPROVAL_REQUIRED",
                            "intent_sha256": intent_sha256,
                            "approval_id": created.id,
                        },
                    )
                )

            approval = await self._approval_service.create_pending(
                intent,
                risk_level=tool.risk_level,
                on_before_commit=_audit_require_approval,
            )
            return PolicyDecision(
                verdict=PolicyVerdict.REQUIRE_APPROVAL,
                risk_level=tool.risk_level,
                reason_code="WRITE_APPROVAL_REQUIRED",
                intent_sha256=intent_sha256,
                approval_id=approval.id,
            )

        await self._audit_repo.append(
            AuditSpan.for_intent(
                intent,
                plane=AuditPlane.CONTROL,
                action="policy.evaluate",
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
