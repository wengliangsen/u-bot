from __future__ import annotations

from datetime import datetime
from uuid import uuid4

from pydantic import BaseModel

from ubot.control.models import AuditPlane, AuditSpan, AuditStatus
from ubot.control.redactor import Redactor
from ubot.db.repositories import (
    AuditSpanRepository,
    SystemFlagRecord,
    SystemFlagRepository,
)

KILL_SWITCH_KEY = "kill_switch"
KILL_SWITCH_ACTIVE_CODE = "KILL_SWITCH_ACTIVE"


class KillSwitchState(BaseModel):
    active: bool = False
    reason: str | None = None
    updated_by: str | None = None
    updated_at: datetime | None = None


class KillSwitchService:
    """Persistent Control-Plane global read-only KillSwitch backed by system_flags."""

    def __init__(
        self,
        *,
        flag_repo: SystemFlagRepository,
        audit_repo: AuditSpanRepository,
        redactor: Redactor | None = None,
    ) -> None:
        self._flag_repo = flag_repo
        self._audit_repo = audit_repo
        self._redactor = redactor if redactor is not None else Redactor()

    async def get_state(self) -> KillSwitchState:
        row = await self._flag_repo.get(KILL_SWITCH_KEY)
        if row is None:
            return KillSwitchState(active=False)
        return KillSwitchState(
            active=row.bool_value,
            reason=row.reason,
            updated_by=row.updated_by,
            updated_at=row.updated_at,
        )

    async def is_active(self) -> bool:
        row = await self._flag_repo.get(KILL_SWITCH_KEY)
        return bool(row.bool_value) if row is not None else False

    async def set_state(
        self,
        *,
        active: bool,
        actor_id: str,
        reason: str,
        trace_id: str | None = None,
    ) -> KillSwitchState:
        cleaned_reason = reason.strip()
        if not cleaned_reason:
            raise ValueError("KillSwitch reason must not be blank")
        safe_reason = self._redactor.redact_text(cleaned_reason)
        resolved_trace_id = trace_id or str(uuid4())
        action = "kill_switch.enable" if active else "kill_switch.disable"

        async def _audit_change(record: SystemFlagRecord) -> None:
            await self._audit_repo.append(
                AuditSpan(
                    trace_id=resolved_trace_id,
                    plane=AuditPlane.CONTROL,
                    action=action,
                    actor_id=actor_id,
                    status=AuditStatus.COMPLETED,
                    payload_json={
                        "key": KILL_SWITCH_KEY,
                        "active": record.bool_value,
                        "reason": record.reason,
                    },
                )
            )

        updated = await self._flag_repo.upsert_flag(
            key=KILL_SWITCH_KEY,
            bool_value=active,
            updated_by=actor_id,
            reason=safe_reason,
            on_before_commit=_audit_change,
        )
        return KillSwitchState(
            active=updated.bool_value,
            reason=updated.reason,
            updated_by=updated.updated_by,
            updated_at=updated.updated_at,
        )
