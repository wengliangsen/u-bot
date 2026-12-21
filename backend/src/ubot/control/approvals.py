from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from ubot.control.errors import SecurityError
from ubot.control.hashing import compute_intent_sha256
from ubot.control.kill_switch import KILL_SWITCH_ACTIVE_CODE, KillSwitchService
from ubot.control.models import (
    ActionIntent,
    ApprovalRecord,
    ApprovalStatus,
    AuditPlane,
    AuditSpan,
    AuditStatus,
    RiskLevel,
)
from ubot.control.redactor import Redactor
from ubot.control.tokens import ExecutionTokenService
from ubot.db.repositories import ApprovalRepository, AuditSpanRepository, IssuedTokenRecord


class ApprovalService:
    """Deterministic Control-Plane state machine for Approval -> ExecutionToken (ADR-0001)."""

    def __init__(
        self,
        *,
        approval_repo: ApprovalRepository,
        token_service: ExecutionTokenService,
        audit_repo: AuditSpanRepository,
        default_ttl_sec: int = 1800,
        redactor: Redactor | None = None,
        kill_switch: KillSwitchService | None = None,
    ) -> None:
        self._approval_repo = approval_repo
        self._token_service = token_service
        self._audit_repo = audit_repo
        self._default_ttl_sec = default_ttl_sec
        self._redactor = redactor if redactor is not None else Redactor()
        self._kill_switch = kill_switch

    async def create_pending(
        self,
        intent: ActionIntent,
        *,
        risk_level: RiskLevel,
        risk_summary: str | None = None,
        window_start: datetime | None = None,
        window_end: datetime | None = None,
        expires_at: datetime | None = None,
        on_before_commit: Callable[[ApprovalRecord], Awaitable[Any]] | None = None,
    ) -> ApprovalRecord:
        if window_start is not None and window_end is not None and window_start >= window_end:
            raise ValueError("window_start must be earlier than window_end")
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
        return await self._approval_repo.create(record, on_before_commit=on_before_commit)

    async def attach_risk_summary(
        self,
        approval_id: str,
        *,
        risk_summary: str,
    ) -> ApprovalRecord | None:
        return await self._approval_repo.update_risk_summary(
            approval_id,
            risk_summary=risk_summary,
        )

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

    def _make_kill_switch_denied_auditor(
        self,
        *,
        action: str,
        actor_id: str,
    ) -> Callable[[ApprovalRecord], Awaitable[Any]]:
        async def _audit_blocked(existing: ApprovalRecord) -> None:
            await self._audit_repo.append(
                AuditSpan(
                    trace_id=existing.trace_id,
                    plane=AuditPlane.CONTROL,
                    action=action,
                    actor_id=actor_id,
                    plugin_id=existing.plugin_id,
                    tool_name=existing.tool_name,
                    status=AuditStatus.DENIED,
                    payload_json={
                        "approval_id": existing.id,
                        "error_code": KILL_SWITCH_ACTIVE_CODE,
                    },
                )
            )

        return _audit_blocked

    async def approve_and_issue_token(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
    ) -> tuple[ApprovalRecord, ActionIntent, str]:
        """Atomically approve a PENDING write_confirm request and persist its single 60s token."""
        minted_token: str | None = None
        verified_intent: ActionIntent | None = None

        def _build_token(record: ApprovalRecord) -> IssuedTokenRecord:
            nonlocal minted_token, verified_intent
            verified_intent = self._reconstruct_verified_intent(record)
            token_str, _, issued_record = self._token_service.mint(
                verified_intent,
                intent_sha256=record.intent_sha256,
                approval_id=record.id,
            )
            minted_token = token_str
            return issued_record

        async def _audit_approve(
            claimed: ApprovalRecord,
            issued_record: IssuedTokenRecord,
        ) -> None:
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
                        "jti": issued_record.jti,
                    },
                )
            )

        claimed, _ = await self._approval_repo.claim_and_record_token(
            approval_id,
            expected_status=ApprovalStatus.PENDING,
            required_risk_level=RiskLevel.WRITE_CONFIRM,
            approver_actor_id=approver_actor_id,
            token_builder=_build_token,
            on_before_commit=_audit_approve,
            reject_if_kill_switch_active=self._kill_switch is not None,
            on_kill_switch_blocked=(
                self._make_kill_switch_denied_auditor(
                    action="approval.approve",
                    actor_id=approver_actor_id,
                )
                if self._kill_switch is not None
                else None
            ),
        )
        assert minted_token is not None and verified_intent is not None
        return claimed, verified_intent, minted_token

    async def approve_locked(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
    ) -> ApprovalRecord:
        """Approve a write_locked request without issuing a token yet (PENDING -> APPROVED)."""

        async def _audit_approve_locked(approved: ApprovalRecord) -> None:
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

        return await self._approval_repo.transition_pending_to_approved(
            approval_id,
            approver_actor_id=approver_actor_id,
            on_before_commit=_audit_approve_locked,
        )

    async def issue_token_for_approved(
        self,
        approval_id: str,
        *,
        requester_actor_id: str,
    ) -> tuple[ApprovalRecord, ActionIntent, str]:
        """Atomically exchange an APPROVED write_locked approval for its single 60s token."""
        minted_token: str | None = None
        verified_intent: ActionIntent | None = None

        def _build_token(record: ApprovalRecord) -> IssuedTokenRecord:
            nonlocal minted_token, verified_intent
            verified_intent = self._reconstruct_verified_intent(record)
            token_str, _, issued_record = self._token_service.mint(
                verified_intent,
                intent_sha256=record.intent_sha256,
                approval_id=record.id,
            )
            minted_token = token_str
            return issued_record

        async def _audit_issue_token(
            claimed: ApprovalRecord,
            issued_record: IssuedTokenRecord,
        ) -> None:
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
                        "jti": issued_record.jti,
                    },
                )
            )

        claimed, _ = await self._approval_repo.claim_and_record_token(
            approval_id,
            expected_status=ApprovalStatus.APPROVED,
            required_risk_level=RiskLevel.WRITE_LOCKED,
            approver_actor_id=None,
            token_builder=_build_token,
            on_before_commit=_audit_issue_token,
            reject_if_kill_switch_active=self._kill_switch is not None,
            on_kill_switch_blocked=(
                self._make_kill_switch_denied_auditor(
                    action="approval.issue_token",
                    actor_id=requester_actor_id,
                )
                if self._kill_switch is not None
                else None
            ),
        )
        assert minted_token is not None and verified_intent is not None
        return claimed, verified_intent, minted_token

    async def reject(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
        reason: str,
    ) -> ApprovalRecord:
        cleaned_reason = self._redactor.redact_text(reason.strip() or "Rejected by administrator")

        async def _audit_reject(rejected: ApprovalRecord) -> None:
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

        return await self._approval_repo.transition_pending_to_rejected(
            approval_id,
            approver_actor_id=approver_actor_id,
            reason=cleaned_reason,
            on_before_commit=_audit_reject,
        )

    async def revoke(
        self,
        approval_id: str,
        *,
        revoker_actor_id: str,
        reason: str,
    ) -> ApprovalRecord:
        cleaned_reason = self._redactor.redact_text(reason.strip() or "Revoked by administrator")
        stored_reason = f"[revoked by {revoker_actor_id}] {cleaned_reason}"

        async def _audit_revoke(revoked: ApprovalRecord) -> None:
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
                        "original_approver": revoked.approved_by,
                        "reason": cleaned_reason,
                    },
                )
            )

        return await self._approval_repo.transition_approved_to_revoked(
            approval_id,
            reason=stored_reason,
            on_before_commit=_audit_revoke,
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
                "APPROVAL_INTEGRITY_ERROR",
                "Stored Approval arguments no longer match bound intent_sha256",
                status_code=409,
            )
        return intent
