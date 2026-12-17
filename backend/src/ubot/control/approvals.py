from __future__ import annotations

from datetime import UTC, datetime, timedelta

from ubot.control.errors import SecurityError
from ubot.control.hashing import compute_intent_sha256
from ubot.control.models import (
    ActionIntent,
    ApprovalRecord,
    ApprovalStatus,
    AuditPlane,
    AuditSpan,
    AuditStatus,
    RiskLevel,
)
from ubot.control.tokens import ExecutionTokenService
from ubot.db.repositories import ApprovalRepository, AuditSpanRepository


class ApprovalService:
    """Deterministic Control-Plane state machine for Approval -> ExecutionToken (ADR-0001)."""

    def __init__(
        self,
        *,
        approval_repo: ApprovalRepository,
        token_service: ExecutionTokenService,
        audit_repo: AuditSpanRepository,
        default_ttl_sec: int = 1800,
    ) -> None:
        self._approval_repo = approval_repo
        self._token_service = token_service
        self._audit_repo = audit_repo
        self._default_ttl_sec = default_ttl_sec

    async def create_pending(
        self,
        intent: ActionIntent,
        *,
        risk_level: RiskLevel,
        risk_summary: str | None = None,
        window_start: datetime | None = None,
        window_end: datetime | None = None,
        expires_at: datetime | None = None,
    ) -> ApprovalRecord:
        now = datetime.now(UTC)
        resolved_expires = (
            expires_at if expires_at is not None else now + timedelta(seconds=self._default_ttl_sec)
        )
        record = ApprovalRecord(
            trace_id=intent.trace_id,
            intent_id=intent.intent_id,
            intent_sha256=compute_intent_sha256(intent),
            actor_id=intent.actor_id,
            plugin_id=intent.plugin_id,
            tool_name=intent.tool_name,
            arguments_json=intent.arguments,
            risk_level=risk_level,
            risk_summary=risk_summary,
            status=ApprovalStatus.PENDING,
            window_start=window_start,
            window_end=window_end,
            expires_at=resolved_expires,
            created_at=now,
            updated_at=now,
        )
        return await self._approval_repo.create(record)

    async def get(self, approval_id: str) -> ApprovalRecord | None:
        await self._approval_repo.expire_overdue()
        return await self._approval_repo.get(approval_id)

    async def list_approvals(
        self,
        *,
        status: ApprovalStatus | None = None,
    ) -> list[ApprovalRecord]:
        await self._approval_repo.expire_overdue()
        return await self._approval_repo.list_approvals(status=status)

    async def approve_and_issue_token(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
    ) -> tuple[ApprovalRecord, ActionIntent, str]:
        """Atomically approve a PENDING write_confirm request and issue its single 60s token."""
        await self._approval_repo.expire_overdue()
        claimed = await self._approval_repo.transition_pending_to_token_issued(
            approval_id,
            approver_actor_id=approver_actor_id,
        )
        if claimed is None:
            await self._raise_transition_error(approval_id, expected=ApprovalStatus.PENDING)
        assert claimed is not None

        intent = self._reconstruct_verified_intent(claimed)
        token_str, claims = await self._token_service.issue(
            intent,
            intent_sha256=claimed.intent_sha256,
            approval_id=claimed.id,
        )
        await self._audit_repo.append(
            AuditSpan(
                trace_id=claimed.trace_id,
                plane=AuditPlane.CONTROL,
                action="approval.approve",
                actor_id=approver_actor_id,
                plugin_id=claimed.plugin_id,
                tool_name=claimed.tool_name,
                status=AuditStatus.COMPLETED,
                payload_json={
                    "approval_id": claimed.id,
                    "requested_by": claimed.actor_id,
                    "intent_sha256": claimed.intent_sha256,
                    "jti": claims.jti,
                },
            )
        )
        return claimed, intent, token_str

    async def approve_locked(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
    ) -> ApprovalRecord:
        """Approve a write_locked request without issuing a token yet (PENDING -> APPROVED)."""
        await self._approval_repo.expire_overdue()
        approved = await self._approval_repo.transition_pending_to_approved(
            approval_id,
            approver_actor_id=approver_actor_id,
        )
        if approved is None:
            await self._raise_transition_error(approval_id, expected=ApprovalStatus.PENDING)
        assert approved is not None

        await self._audit_repo.append(
            AuditSpan(
                trace_id=approved.trace_id,
                plane=AuditPlane.CONTROL,
                action="approval.approve_locked",
                actor_id=approver_actor_id,
                plugin_id=approved.plugin_id,
                tool_name=approved.tool_name,
                status=AuditStatus.COMPLETED,
                payload_json={
                    "approval_id": approved.id,
                    "requested_by": approved.actor_id,
                    "intent_sha256": approved.intent_sha256,
                },
            )
        )
        return approved

    async def issue_token_for_approved(
        self,
        approval_id: str,
        *,
        requester_actor_id: str,
    ) -> tuple[ApprovalRecord, ActionIntent, str]:
        """Exchange an APPROVED write_locked approval for its single 60s token inside its window."""
        await self._approval_repo.expire_overdue()
        claimed = await self._approval_repo.transition_approved_to_token_issued(approval_id)
        if claimed is None:
            await self._raise_transition_error(
                approval_id,
                expected=ApprovalStatus.APPROVED,
                check_window=True,
            )
        assert claimed is not None

        intent = self._reconstruct_verified_intent(claimed)
        token_str, claims = await self._token_service.issue(
            intent,
            intent_sha256=claimed.intent_sha256,
            approval_id=claimed.id,
        )
        await self._audit_repo.append(
            AuditSpan(
                trace_id=claimed.trace_id,
                plane=AuditPlane.CONTROL,
                action="approval.issue_token",
                actor_id=requester_actor_id,
                plugin_id=claimed.plugin_id,
                tool_name=claimed.tool_name,
                status=AuditStatus.COMPLETED,
                payload_json={
                    "approval_id": claimed.id,
                    "intent_sha256": claimed.intent_sha256,
                    "jti": claims.jti,
                },
            )
        )
        return claimed, intent, token_str

    async def reject(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
        reason: str,
    ) -> ApprovalRecord:
        await self._approval_repo.expire_overdue()
        cleaned_reason = reason.strip() or "Rejected by administrator"
        rejected = await self._approval_repo.transition_pending_to_rejected(
            approval_id,
            approver_actor_id=approver_actor_id,
            reason=cleaned_reason,
        )
        if rejected is None:
            await self._raise_transition_error(approval_id, expected=ApprovalStatus.PENDING)
        assert rejected is not None

        await self._audit_repo.append(
            AuditSpan(
                trace_id=rejected.trace_id,
                plane=AuditPlane.CONTROL,
                action="approval.reject",
                actor_id=approver_actor_id,
                plugin_id=rejected.plugin_id,
                tool_name=rejected.tool_name,
                status=AuditStatus.DENIED,
                payload_json={
                    "approval_id": rejected.id,
                    "requested_by": rejected.actor_id,
                    "reason": cleaned_reason,
                },
            )
        )
        return rejected

    async def revoke(
        self,
        approval_id: str,
        *,
        revoker_actor_id: str,
        reason: str,
    ) -> ApprovalRecord:
        await self._approval_repo.expire_overdue()
        cleaned_reason = reason.strip() or "Revoked by administrator"
        revoked = await self._approval_repo.transition_approved_to_revoked(
            approval_id,
            revoker_actor_id=revoker_actor_id,
            reason=cleaned_reason,
        )
        if revoked is None:
            await self._raise_transition_error(approval_id, expected=ApprovalStatus.APPROVED)
        assert revoked is not None

        await self._audit_repo.append(
            AuditSpan(
                trace_id=revoked.trace_id,
                plane=AuditPlane.CONTROL,
                action="approval.revoke",
                actor_id=revoker_actor_id,
                plugin_id=revoked.plugin_id,
                tool_name=revoked.tool_name,
                status=AuditStatus.DENIED,
                payload_json={
                    "approval_id": revoked.id,
                    "requested_by": revoked.actor_id,
                    "reason": cleaned_reason,
                },
            )
        )
        return revoked

    async def _raise_transition_error(
        self,
        approval_id: str,
        *,
        expected: ApprovalStatus,
        check_window: bool = False,
    ) -> None:
        current = await self._approval_repo.get(approval_id)
        if current is None:
            raise SecurityError(
                "APPROVAL_NOT_FOUND",
                f"Approval '{approval_id}' does not exist",
                status_code=404,
            )
        if current.status is ApprovalStatus.EXPIRED:
            raise SecurityError(
                "APPROVAL_EXPIRED",
                f"Approval '{approval_id}' has expired",
                status_code=409,
            )
        if check_window and current.status is expected:
            now = datetime.now(UTC)
            if (current.window_start is not None and now < current.window_start) or (
                current.window_end is not None and now > current.window_end
            ):
                raise SecurityError(
                    "APPROVAL_OUTSIDE_WINDOW",
                    f"Approval '{approval_id}' is outside its allowed execution window",
                    status_code=409,
                )
        raise SecurityError(
            "APPROVAL_INVALID_STATE",
            f"Approval '{approval_id}' is in status '{current.status.value}', "
            f"expected '{expected.value}'",
            status_code=409,
        )

    @staticmethod
    def _reconstruct_verified_intent(record: ApprovalRecord) -> ActionIntent:
        intent = ActionIntent(
            intent_id=record.intent_id,
            trace_id=record.trace_id,
            actor_id=record.actor_id,
            plugin_id=record.plugin_id,
            tool_name=record.tool_name,
            arguments=record.arguments_json,
        )
        if compute_intent_sha256(intent) != record.intent_sha256:
            raise SecurityError(
                "TOKEN_TAMPERED",
                "Stored Approval arguments no longer match bound intent_sha256",
                status_code=403,
            )
        return intent
