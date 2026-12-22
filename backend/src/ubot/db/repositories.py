from __future__ import annotations

from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Protocol

from sqlalchemy import delete, func, select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ubot.control.models import (
    ActorRole,
    ApprovalRecord,
    ApprovalStatus,
    AuditPlane,
    AuditSpan,
    AuditStatus,
    AuditTraceSummary,
    RiskLevel,
    UserRecord,
)
from ubot.control.redactor import Redactor
from ubot.db.tables import (
    ApprovalRow,
    AuditSpanRow,
    ExecutionTokenRow,
    SecretRow,
    SystemFlagRow,
    UserRow,
)


@dataclass(frozen=True)
class IssuedTokenRecord:
    jti: str
    intent_sha256: str
    actor_id: str
    plugin_id: str
    tool_name: str
    expires_at: datetime
    approval_id: str | None = None


@dataclass(frozen=True)
class TokenConsumeOutcome:
    consumed: bool
    error_code: str | None = None


@dataclass(frozen=True)
class SecretMetadata:
    key: str
    description: str | None
    updated_by: str
    created_at: datetime
    updated_at: datetime


@dataclass(frozen=True)
class StoredSecret:
    key: str
    ciphertext: str
    description: str | None
    updated_by: str
    created_at: datetime
    updated_at: datetime


class SecretRepository(Protocol):
    async def upsert(
        self,
        *,
        key: str,
        ciphertext: str,
        description: str | None,
        updated_by: str,
    ) -> SecretMetadata: ...

    async def get(self, key: str) -> StoredSecret | None: ...

    async def list_all(self) -> list[StoredSecret]: ...

    async def list_metadata(self) -> list[SecretMetadata]: ...

    async def delete(self, key: str) -> bool: ...


@dataclass(frozen=True)
class SystemFlagRecord:
    key: str
    bool_value: bool
    updated_by: str
    reason: str | None
    updated_at: datetime


class SystemFlagRepository(Protocol):
    async def get(self, key: str) -> SystemFlagRecord | None: ...

    async def upsert_flag(
        self,
        *,
        key: str,
        bool_value: bool,
        updated_by: str,
        reason: str | None,
        on_before_commit: Callable[[SystemFlagRecord], Awaitable[Any]] | None = None,
    ) -> SystemFlagRecord: ...


class UserRepository(Protocol):
    async def get_by_id(self, user_id: str) -> UserRecord | None: ...

    async def get_by_username(self, username: str) -> UserRecord | None: ...

    async def create(self, user: UserRecord) -> UserRecord: ...

    async def ensure_user(
        self,
        *,
        username: str,
        password_hash: str,
        role: ActorRole,
    ) -> UserRecord: ...


class ExecutionTokenRepository(Protocol):
    async def record_issued(self, token: IssuedTokenRecord) -> None: ...

    async def consume_atomically(
        self,
        jti: str,
        *,
        reject_if_kill_switch_active: bool = False,
    ) -> TokenConsumeOutcome: ...


class AuditSpanRepository(Protocol):
    async def append(self, span: AuditSpan) -> AuditSpan: ...

    async def list_by_trace(self, trace_id: str) -> list[AuditSpan]: ...


class ApprovalRepository(Protocol):
    async def create(
        self,
        record: ApprovalRecord,
        *,
        on_before_commit: Callable[[ApprovalRecord], Awaitable[Any]] | None = None,
    ) -> ApprovalRecord: ...

    async def get(self, approval_id: str) -> ApprovalRecord | None: ...

    async def list_approvals(
        self,
        *,
        status: ApprovalStatus | None = None,
    ) -> list[ApprovalRecord]: ...

    async def update_risk_summary(
        self,
        approval_id: str,
        *,
        risk_summary: str,
    ) -> ApprovalRecord | None: ...

    async def expire_overdue(self) -> int: ...

    async def claim_and_record_token(
        self,
        approval_id: str,
        *,
        expected_status: ApprovalStatus,
        required_risk_level: RiskLevel | None,
        approver_actor_id: str | None,
        token_builder: Callable[[ApprovalRecord], IssuedTokenRecord],
        on_before_commit: Callable[[ApprovalRecord, IssuedTokenRecord], Awaitable[Any]]
        | None = None,
        reject_if_kill_switch_active: bool = False,
        on_kill_switch_blocked: Callable[[ApprovalRecord], Awaitable[Any]] | None = None,
    ) -> tuple[ApprovalRecord, IssuedTokenRecord]: ...

    async def transition_pending_to_approved(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
        on_before_commit: Callable[[ApprovalRecord], Awaitable[Any]] | None = None,
    ) -> ApprovalRecord: ...

    async def transition_pending_to_rejected(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
        reason: str,
        on_before_commit: Callable[[ApprovalRecord], Awaitable[Any]] | None = None,
    ) -> ApprovalRecord: ...

    async def transition_approved_to_revoked(
        self,
        approval_id: str,
        *,
        reason: str,
        on_before_commit: Callable[[ApprovalRecord], Awaitable[Any]] | None = None,
    ) -> ApprovalRecord: ...


_active_audit_session: ContextVar[tuple[async_sessionmaker[AsyncSession], AsyncSession] | None] = (
    ContextVar("_active_audit_session", default=None)
)

_LOCK_SYSTEM_FLAG_EXCLUSIVE_SQL = text(
    "SELECT pg_advisory_xact_lock(hashtext('ubot:system_flags'), hashtext(:key))"
)
_LOCK_SYSTEM_FLAG_SHARED_SQL = text(
    "SELECT pg_advisory_xact_lock_shared(hashtext('ubot:system_flags'), hashtext(:key))"
)


async def _lock_system_flag(
    session: AsyncSession,
    key: str,
    *,
    exclusive: bool,
) -> None:
    """Serialize system_flags readers and writers even before the flag row exists."""
    stmt = _LOCK_SYSTEM_FLAG_EXCLUSIVE_SQL if exclusive else _LOCK_SYSTEM_FLAG_SHARED_SQL
    await session.execute(stmt, {"key": key})


class PostgresUserRepository:
    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def get_by_id(self, user_id: str) -> UserRecord | None:
        async with self._session_factory() as session:
            result = await session.execute(select(UserRow).where(UserRow.id == user_id))
            row = result.scalar_one_or_none()
            return self._to_model(row) if row is not None else None

    async def get_by_username(self, username: str) -> UserRecord | None:
        async with self._session_factory() as session:
            result = await session.execute(select(UserRow).where(UserRow.username == username))
            row = result.scalar_one_or_none()
            return self._to_model(row) if row is not None else None

    async def create(self, user: UserRecord) -> UserRecord:
        async with self._session_factory() as session:
            row = UserRow(
                id=user.id,
                username=user.username,
                password_hash=user.password_hash,
                role=user.role.value,
                is_active=user.is_active,
                created_at=user.created_at,
            )
            session.add(row)
            await session.commit()
            await session.refresh(row)
            return self._to_model(row)

    async def ensure_user(
        self,
        *,
        username: str,
        password_hash: str,
        role: ActorRole,
    ) -> UserRecord:
        existing = await self.get_by_username(username)
        if existing is not None:
            return existing
        return await self.create(
            UserRecord(username=username, password_hash=password_hash, role=role)
        )

    @staticmethod
    def _to_model(row: UserRow) -> UserRecord:
        return UserRecord(
            id=row.id,
            username=row.username,
            password_hash=row.password_hash,
            role=ActorRole(row.role),
            is_active=row.is_active,
            created_at=row.created_at,
        )


class PostgresExecutionTokenRepository:
    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def record_issued(self, token: IssuedTokenRecord) -> None:
        async with self._session_factory() as session:
            row = ExecutionTokenRow(
                jti=token.jti,
                approval_id=token.approval_id,
                intent_sha256=token.intent_sha256,
                actor_id=token.actor_id,
                plugin_id=token.plugin_id,
                tool_name=token.tool_name,
                expires_at=token.expires_at,
                consumed_at=None,
            )
            session.add(row)
            await session.commit()

    async def consume_atomically(
        self,
        jti: str,
        *,
        reject_if_kill_switch_active: bool = False,
    ) -> TokenConsumeOutcome:
        async with self._session_factory() as session:
            if reject_if_kill_switch_active:
                await _lock_system_flag(session, "kill_switch", exclusive=False)
                ks_res = await session.execute(
                    select(SystemFlagRow.bool_value).where(SystemFlagRow.key == "kill_switch")
                )
                if ks_res.scalar_one_or_none() is True:
                    await session.rollback()
                    return TokenConsumeOutcome(consumed=False, error_code="KILL_SWITCH_ACTIVE")

                update_sql = text(
                    """
                    UPDATE execution_tokens
                    SET consumed_at = NOW()
                    WHERE jti = :jti
                      AND consumed_at IS NULL
                      AND expires_at > NOW()
                      AND NOT EXISTS (
                          SELECT 1 FROM system_flags
                          WHERE key = 'kill_switch' AND bool_value = true
                      )
                    RETURNING jti
                    """
                )
            else:
                update_sql = text(
                    """
                    UPDATE execution_tokens
                    SET consumed_at = NOW()
                    WHERE jti = :jti
                      AND consumed_at IS NULL
                      AND expires_at > NOW()
                    RETURNING jti
                    """
                )
            result = await session.execute(update_sql, {"jti": jti})
            consumed_jti = result.scalar_one_or_none()
            if consumed_jti is not None:
                await session.commit()
                return TokenConsumeOutcome(consumed=True, error_code=None)

            if reject_if_kill_switch_active:
                ks_check = await session.execute(
                    select(SystemFlagRow.bool_value).where(SystemFlagRow.key == "kill_switch")
                )
                if ks_check.scalar_one_or_none() is True:
                    await session.rollback()
                    return TokenConsumeOutcome(consumed=False, error_code="KILL_SWITCH_ACTIVE")

            inspect = await session.execute(
                select(
                    ExecutionTokenRow.consumed_at,
                    ExecutionTokenRow.expires_at,
                    func.now().label("db_now"),
                ).where(ExecutionTokenRow.jti == jti)
            )
            row = inspect.first()
            await session.rollback()
            if row is None:
                return TokenConsumeOutcome(consumed=False, error_code="TOKEN_INVALID")
            consumed_at, expires_at, db_now = row
            if consumed_at is not None:
                return TokenConsumeOutcome(consumed=False, error_code="TOKEN_REPLAYED")
            now_ref = db_now if db_now is not None else datetime.now(UTC)
            if expires_at <= now_ref:
                return TokenConsumeOutcome(consumed=False, error_code="TOKEN_EXPIRED")
            return TokenConsumeOutcome(consumed=False, error_code="TOKEN_INVALID")


class PostgresAuditSpanRepository:
    def __init__(
        self,
        session_factory: async_sessionmaker[AsyncSession],
        *,
        redactor: Redactor | None = None,
    ) -> None:
        self._session_factory = session_factory
        self._redactor = redactor if redactor is not None else Redactor()

    async def append(self, span: AuditSpan) -> AuditSpan:
        active = _active_audit_session.get()
        if active is not None and active[0] is self._session_factory:
            row = self._to_row(span)
            active[1].add(row)
            await active[1].flush()
            return self._to_model(row)

        async with self._session_factory() as session:
            row = self._to_row(span)
            session.add(row)
            await session.commit()
            await session.refresh(row)
            return self._to_model(row)

    def _to_row(self, span: AuditSpan) -> AuditSpanRow:
        redacted_payload: dict[str, Any] = self._redactor.redact(span.payload_json)
        redacted_tool_name = (
            self._redactor.redact_text(span.tool_name) if span.tool_name is not None else None
        )
        return AuditSpanRow(
            id=span.id,
            trace_id=span.trace_id,
            parent_span_id=span.parent_span_id,
            plane=span.plane.value,
            action=span.action,
            actor_id=span.actor_id,
            plugin_id=span.plugin_id,
            tool_name=redacted_tool_name,
            skill_id=span.skill_id,
            status=span.status.value,
            payload_json=redacted_payload,
            created_at=span.created_at,
        )

    async def list_by_trace(self, trace_id: str) -> list[AuditSpan]:
        async with self._session_factory() as session:
            result = await session.execute(
                select(AuditSpanRow)
                .where(AuditSpanRow.trace_id == trace_id)
                .order_by(
                    AuditSpanRow.created_at.asc(),
                    AuditSpanRow.parent_span_id.is_not(None).asc(),
                    AuditSpanRow.id.asc(),
                )
            )
            return [self._to_model(row) for row in result.scalars().all()]

    async def list_traces(
        self,
        *,
        page: int = 1,
        page_size: int = 20,
        plane: AuditPlane | None = None,
        status: AuditStatus | None = None,
        actor_id: str | None = None,
    ) -> tuple[list[AuditTraceSummary], int]:
        filter_clauses = []
        if plane is not None:
            filter_clauses.append(AuditSpanRow.plane == plane.value)
        if status is not None:
            filter_clauses.append(AuditSpanRow.status == status.value)
        if actor_id is not None:
            filter_clauses.append(AuditSpanRow.actor_id == actor_id)

        async with self._session_factory() as session:
            matching_traces = (
                select(AuditSpanRow.trace_id).distinct().where(*filter_clauses)
                if filter_clauses
                else None
            )

            count_stmt = select(func.count(func.distinct(AuditSpanRow.trace_id)))
            if matching_traces is not None:
                count_stmt = count_stmt.where(AuditSpanRow.trace_id.in_(matching_traces))
            total = int((await session.execute(count_stmt)).scalar_one() or 0)
            offset = (page - 1) * page_size
            if total == 0 or offset >= total:
                return [], total

            ended_col = func.max(AuditSpanRow.created_at).label("ended_at")
            page_stmt = select(AuditSpanRow.trace_id, ended_col)
            if matching_traces is not None:
                page_stmt = page_stmt.where(AuditSpanRow.trace_id.in_(matching_traces))
            page_stmt = (
                page_stmt.group_by(AuditSpanRow.trace_id)
                .order_by(ended_col.desc(), AuditSpanRow.trace_id.desc())
                .limit(page_size)
                .offset(offset)
            )
            page_rows = (await session.execute(page_stmt)).all()
            ordered_trace_ids = [row[0] for row in page_rows]
            if not ordered_trace_ids:
                return [], total

            spans_stmt = (
                select(AuditSpanRow)
                .where(AuditSpanRow.trace_id.in_(ordered_trace_ids))
                .order_by(
                    AuditSpanRow.created_at.asc(),
                    AuditSpanRow.parent_span_id.is_not(None).asc(),
                    AuditSpanRow.id.asc(),
                )
            )
            grouped: dict[str, list[AuditSpan]] = {tid: [] for tid in ordered_trace_ids}
            for row in (await session.execute(spans_stmt)).scalars().all():
                grouped[row.trace_id].append(self._to_model(row))

            plane_order = (AuditPlane.DECISION, AuditPlane.CONTROL, AuditPlane.EXECUTION)
            summaries: list[AuditTraceSummary] = []
            for tid in ordered_trace_ids:
                spans = grouped[tid]
                if not spans:
                    continue
                present_planes = {s.plane for s in spans}
                actors: list[str] = []
                actions: list[str] = []
                plugin_id: str | None = None
                tool_name: str | None = None
                skill_id: str | None = None
                for span in spans:
                    if span.actor_id not in actors:
                        actors.append(span.actor_id)
                    if span.action not in actions:
                        actions.append(span.action)
                    if plugin_id is None and span.plugin_id is not None:
                        plugin_id = span.plugin_id
                    if tool_name is None and span.tool_name is not None:
                        tool_name = span.tool_name
                    if skill_id is None and span.skill_id is not None:
                        skill_id = span.skill_id

                summaries.append(
                    AuditTraceSummary(
                        trace_id=tid,
                        span_count=len(spans),
                        planes=[p for p in plane_order if p in present_planes],
                        actor_ids=actors,
                        actions=actions,
                        plugin_id=plugin_id,
                        tool_name=tool_name,
                        skill_id=skill_id,
                        latest_status=spans[-1].status,
                        has_denied_or_failed=any(
                            s.status in {AuditStatus.DENIED, AuditStatus.FAILED} for s in spans
                        ),
                        started_at=spans[0].created_at,
                        ended_at=spans[-1].created_at,
                    )
                )
            return summaries, total

    def _to_model(self, row: AuditSpanRow) -> AuditSpan:
        safe_payload: dict[str, Any] = self._redactor.redact(row.payload_json)
        safe_tool = (
            self._redactor.redact_text(row.tool_name) if row.tool_name is not None else None
        )
        return AuditSpan(
            id=row.id,
            trace_id=row.trace_id,
            parent_span_id=row.parent_span_id,
            plane=AuditPlane(row.plane),
            action=row.action,
            actor_id=row.actor_id,
            plugin_id=row.plugin_id,
            tool_name=safe_tool,
            skill_id=row.skill_id,
            status=AuditStatus(row.status),
            payload_json=safe_payload,
            created_at=row.created_at,
        )


class PostgresApprovalRepository:
    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def create(
        self,
        record: ApprovalRecord,
        *,
        on_before_commit: Callable[[ApprovalRecord], Awaitable[Any]] | None = None,
    ) -> ApprovalRecord:
        async with self._session_factory() as session:
            row = ApprovalRow(
                id=record.id,
                trace_id=record.trace_id,
                intent_id=record.intent_id,
                intent_sha256=record.intent_sha256,
                actor_id=record.actor_id,
                plugin_id=record.plugin_id,
                tool_name=record.tool_name,
                arguments_json=record.arguments_json,
                risk_level=record.risk_level.value,
                risk_summary=record.risk_summary,
                status=record.status.value,
                approved_by=record.approved_by,
                reject_reason=record.reject_reason,
                window_start=record.window_start,
                window_end=record.window_end,
                expires_at=record.expires_at,
                created_at=record.created_at,
                updated_at=record.updated_at,
            )
            session.add(row)
            await session.flush()
            created = self._to_model(row)
            if on_before_commit is not None:
                ctx_token = _active_audit_session.set((self._session_factory, session))
                try:
                    await on_before_commit(created)
                finally:
                    _active_audit_session.reset(ctx_token)
            await session.commit()
            await session.refresh(row)
            return self._to_model(row)

    async def get(self, approval_id: str) -> ApprovalRecord | None:
        async with self._session_factory() as session:
            result = await session.execute(
                select(ApprovalRow).where(ApprovalRow.id == approval_id)
            )
            row = result.scalar_one_or_none()
            return self._to_model(row) if row is not None else None

    async def list_approvals(
        self,
        *,
        status: ApprovalStatus | None = None,
    ) -> list[ApprovalRecord]:
        async with self._session_factory() as session:
            stmt = select(ApprovalRow).order_by(
                ApprovalRow.created_at.desc(),
                ApprovalRow.id.desc(),
            )
            if status is not None:
                stmt = stmt.where(ApprovalRow.status == status.value)
            result = await session.execute(stmt)
            return [self._to_model(row) for row in result.scalars().all()]

    async def update_risk_summary(
        self,
        approval_id: str,
        *,
        risk_summary: str,
    ) -> ApprovalRecord | None:
        async with self._session_factory() as session:
            stmt = (
                update(ApprovalRow)
                .where(
                    ApprovalRow.id == approval_id,
                    ApprovalRow.status == ApprovalStatus.PENDING.value,
                    ApprovalRow.expires_at > func.now(),
                )
                .values(risk_summary=risk_summary, updated_at=func.now())
                .returning(ApprovalRow)
            )
            result = await session.execute(stmt)
            row = result.scalar_one_or_none()
            await session.commit()
            return self._to_model(row) if row is not None else None

    async def expire_overdue(self) -> int:
        async with self._session_factory() as session:
            stmt = (
                update(ApprovalRow)
                .where(
                    ApprovalRow.status.in_(
                        [ApprovalStatus.PENDING.value, ApprovalStatus.APPROVED.value]
                    ),
                    ApprovalRow.expires_at <= func.now(),
                )
                .values(status=ApprovalStatus.EXPIRED.value, updated_at=func.now())
                .returning(ApprovalRow.id)
            )
            result = await session.execute(stmt)
            expired_ids = result.scalars().all()
            await session.commit()
            return len(expired_ids)

    async def _lock_and_validate_row(
        self,
        session: AsyncSession,
        approval_id: str,
        *,
        expected_status: ApprovalStatus,
        required_risk_level: RiskLevel | None,
        check_window: bool,
    ) -> tuple[ApprovalRow, datetime]:
        from ubot.control.errors import SecurityError

        result = await session.execute(
            select(ApprovalRow).where(ApprovalRow.id == approval_id).with_for_update()
        )
        row = result.scalar_one_or_none()
        if row is None:
            raise SecurityError(
                "APPROVAL_NOT_FOUND",
                f"Approval '{approval_id}' does not exist",
                status_code=404,
            )

        db_now_res = await session.execute(select(func.now()))
        db_now = db_now_res.scalar_one()
        now_ref = db_now if db_now is not None else datetime.now(UTC)

        if row.status in {ApprovalStatus.PENDING.value, ApprovalStatus.APPROVED.value} and (
            row.expires_at <= now_ref
        ):
            row.status = ApprovalStatus.EXPIRED.value
            row.updated_at = now_ref
            await session.commit()
            raise SecurityError(
                "APPROVAL_EXPIRED",
                f"Approval '{approval_id}' has expired",
                status_code=409,
            )

        if row.status == ApprovalStatus.EXPIRED.value:
            raise SecurityError(
                "APPROVAL_EXPIRED",
                f"Approval '{approval_id}' has expired",
                status_code=409,
            )

        if row.status != expected_status.value:
            raise SecurityError(
                "APPROVAL_INVALID_STATE",
                f"Approval '{approval_id}' is in status '{row.status}', "
                f"expected '{expected_status.value}'",
                status_code=409,
            )

        if required_risk_level is not None and row.risk_level != required_risk_level.value:
            if required_risk_level is RiskLevel.WRITE_CONFIRM:
                raise SecurityError(
                    "APPROVAL_REQUIRES_LOCKED_FLOW",
                    f"Approval '{approval_id}' has risk_level '{row.risk_level}' "
                    f"and cannot be immediately executed via write_confirm approve",
                    status_code=409,
                )
            raise SecurityError(
                "APPROVAL_REQUIRES_CONFIRM_FLOW",
                f"Approval '{approval_id}' has risk_level '{row.risk_level}' "
                f"and requires write_confirm flow instead of write_locked flow",
                status_code=409,
            )

        if check_window and (
            (row.window_start is not None and now_ref < row.window_start)
            or (row.window_end is not None and now_ref > row.window_end)
        ):
            raise SecurityError(
                "APPROVAL_OUTSIDE_WINDOW",
                f"Approval '{approval_id}' is outside its allowed execution window",
                status_code=409,
            )

        return row, now_ref

    async def claim_and_record_token(
        self,
        approval_id: str,
        *,
        expected_status: ApprovalStatus,
        required_risk_level: RiskLevel | None,
        approver_actor_id: str | None,
        token_builder: Callable[[ApprovalRecord], IssuedTokenRecord],
        on_before_commit: Callable[[ApprovalRecord, IssuedTokenRecord], Awaitable[Any]]
        | None = None,
        reject_if_kill_switch_active: bool = False,
        on_kill_switch_blocked: Callable[[ApprovalRecord], Awaitable[Any]] | None = None,
    ) -> tuple[ApprovalRecord, IssuedTokenRecord]:
        """Atomically lock Approval, check KillSwitch/state/integrity, and persist token + audit."""
        from ubot.control.errors import SecurityError

        async with self._session_factory() as session:
            row, now_ref = await self._lock_and_validate_row(
                session,
                approval_id,
                expected_status=expected_status,
                required_risk_level=required_risk_level,
                check_window=True,
            )

            snapshot = self._to_model(row)
            if reject_if_kill_switch_active:
                await _lock_system_flag(session, "kill_switch", exclusive=False)
                ks_res = await session.execute(
                    select(SystemFlagRow.bool_value).where(SystemFlagRow.key == "kill_switch")
                )
                if ks_res.scalar_one_or_none() is True:
                    if on_kill_switch_blocked is not None:
                        ctx_token = _active_audit_session.set((self._session_factory, session))
                        try:
                            await on_kill_switch_blocked(snapshot)
                        finally:
                            _active_audit_session.reset(ctx_token)
                        await session.commit()
                    raise SecurityError(
                        "KILL_SWITCH_ACTIVE",
                        "Global KillSwitch is active; non-read approvals cannot issue "
                        "ExecutionToken",
                        status_code=503,
                        trace_id=snapshot.trace_id,
                    )

            # Validate intent integrity and mint token BEFORE mutating Approval row
            issued_token = token_builder(snapshot)

            row.status = ApprovalStatus.TOKEN_ISSUED.value
            if approver_actor_id is not None:
                row.approved_by = approver_actor_id
            row.updated_at = now_ref

            session.add(
                ExecutionTokenRow(
                    jti=issued_token.jti,
                    approval_id=issued_token.approval_id,
                    intent_sha256=issued_token.intent_sha256,
                    actor_id=issued_token.actor_id,
                    plugin_id=issued_token.plugin_id,
                    tool_name=issued_token.tool_name,
                    expires_at=issued_token.expires_at,
                    consumed_at=None,
                )
            )
            await session.flush()
            claimed = self._to_model(row)
            if on_before_commit is not None:
                ctx_token = _active_audit_session.set((self._session_factory, session))
                try:
                    await on_before_commit(claimed, issued_token)
                finally:
                    _active_audit_session.reset(ctx_token)
            await session.commit()
            await session.refresh(row)
            return self._to_model(row), issued_token

    async def _atomic_status_transition(
        self,
        approval_id: str,
        *,
        expected_status: ApprovalStatus,
        required_risk_level: RiskLevel | None,
        new_status: ApprovalStatus,
        approver_actor_id: str | None = None,
        reject_reason: str | None = None,
        on_before_commit: Callable[[ApprovalRecord], Awaitable[Any]] | None = None,
    ) -> ApprovalRecord:
        async with self._session_factory() as session:
            row, now_ref = await self._lock_and_validate_row(
                session,
                approval_id,
                expected_status=expected_status,
                required_risk_level=required_risk_level,
                check_window=False,
            )
            row.status = new_status.value
            if approver_actor_id is not None:
                row.approved_by = approver_actor_id
            if reject_reason is not None:
                row.reject_reason = reject_reason
            row.updated_at = now_ref
            await session.flush()
            updated = self._to_model(row)
            if on_before_commit is not None:
                ctx_token = _active_audit_session.set((self._session_factory, session))
                try:
                    await on_before_commit(updated)
                finally:
                    _active_audit_session.reset(ctx_token)
            await session.commit()
            await session.refresh(row)
            return self._to_model(row)

    async def transition_pending_to_approved(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
        on_before_commit: Callable[[ApprovalRecord], Awaitable[Any]] | None = None,
    ) -> ApprovalRecord:
        return await self._atomic_status_transition(
            approval_id,
            expected_status=ApprovalStatus.PENDING,
            required_risk_level=RiskLevel.WRITE_LOCKED,
            new_status=ApprovalStatus.APPROVED,
            approver_actor_id=approver_actor_id,
            on_before_commit=on_before_commit,
        )

    async def transition_pending_to_rejected(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
        reason: str,
        on_before_commit: Callable[[ApprovalRecord], Awaitable[Any]] | None = None,
    ) -> ApprovalRecord:
        return await self._atomic_status_transition(
            approval_id,
            expected_status=ApprovalStatus.PENDING,
            required_risk_level=None,
            new_status=ApprovalStatus.REJECTED,
            approver_actor_id=approver_actor_id,
            reject_reason=reason,
            on_before_commit=on_before_commit,
        )

    async def transition_approved_to_revoked(
        self,
        approval_id: str,
        *,
        reason: str,
        on_before_commit: Callable[[ApprovalRecord], Awaitable[Any]] | None = None,
    ) -> ApprovalRecord:
        return await self._atomic_status_transition(
            approval_id,
            expected_status=ApprovalStatus.APPROVED,
            required_risk_level=None,
            new_status=ApprovalStatus.REVOKED,
            reject_reason=reason,
            on_before_commit=on_before_commit,
        )

    @staticmethod
    def _to_model(row: ApprovalRow) -> ApprovalRecord:
        return ApprovalRecord(
            id=row.id,
            trace_id=row.trace_id,
            intent_id=row.intent_id,
            intent_sha256=row.intent_sha256,
            actor_id=row.actor_id,
            plugin_id=row.plugin_id,
            tool_name=row.tool_name,
            arguments_json=row.arguments_json,
            risk_level=RiskLevel(row.risk_level),
            risk_summary=row.risk_summary,
            status=ApprovalStatus(row.status),
            approved_by=row.approved_by,
            reject_reason=row.reject_reason,
            window_start=row.window_start,
            window_end=row.window_end,
            expires_at=row.expires_at,
            created_at=row.created_at,
            updated_at=row.updated_at,
        )


class PostgresSecretRepository:
    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def upsert(
        self,
        *,
        key: str,
        ciphertext: str,
        description: str | None,
        updated_by: str,
    ) -> SecretMetadata:
        async with self._session_factory() as session:
            stmt = (
                pg_insert(SecretRow)
                .values(
                    key=key,
                    ciphertext=ciphertext,
                    description=description,
                    updated_by=updated_by,
                )
                .on_conflict_do_update(
                    index_elements=[SecretRow.key],
                    set_={
                        "ciphertext": ciphertext,
                        "description": description,
                        "updated_by": updated_by,
                        "updated_at": func.now(),
                    },
                )
                .returning(SecretRow)
            )
            result = await session.execute(stmt)
            row = result.scalar_one()
            await session.commit()
            return self._to_metadata(row)

    async def get(self, key: str) -> StoredSecret | None:
        async with self._session_factory() as session:
            result = await session.execute(select(SecretRow).where(SecretRow.key == key))
            row = result.scalar_one_or_none()
            return self._to_stored(row) if row is not None else None

    async def list_all(self) -> list[StoredSecret]:
        async with self._session_factory() as session:
            result = await session.execute(select(SecretRow).order_by(SecretRow.key.asc()))
            return [self._to_stored(row) for row in result.scalars().all()]

    async def list_metadata(self) -> list[SecretMetadata]:
        async with self._session_factory() as session:
            result = await session.execute(select(SecretRow).order_by(SecretRow.key.asc()))
            return [self._to_metadata(row) for row in result.scalars().all()]

    async def delete(self, key: str) -> bool:
        async with self._session_factory() as session:
            result = await session.execute(
                delete(SecretRow).where(SecretRow.key == key).returning(SecretRow.key)
            )
            deleted = result.scalar_one_or_none()
            await session.commit()
            return deleted is not None

    @staticmethod
    def _to_metadata(row: SecretRow) -> SecretMetadata:
        return SecretMetadata(
            key=row.key,
            description=row.description,
            updated_by=row.updated_by,
            created_at=row.created_at,
            updated_at=row.updated_at,
        )

    @staticmethod
    def _to_stored(row: SecretRow) -> StoredSecret:
        return StoredSecret(
            key=row.key,
            ciphertext=row.ciphertext,
            description=row.description,
            updated_by=row.updated_by,
            created_at=row.created_at,
            updated_at=row.updated_at,
        )


class PostgresSystemFlagRepository:
    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def get(self, key: str) -> SystemFlagRecord | None:
        async with self._session_factory() as session:
            result = await session.execute(select(SystemFlagRow).where(SystemFlagRow.key == key))
            row = result.scalar_one_or_none()
            return self._to_record(row) if row is not None else None

    async def upsert_flag(
        self,
        *,
        key: str,
        bool_value: bool,
        updated_by: str,
        reason: str | None,
        on_before_commit: Callable[[SystemFlagRecord], Awaitable[Any]] | None = None,
    ) -> SystemFlagRecord:
        async with self._session_factory() as session:
            await _lock_system_flag(session, key, exclusive=True)
            stmt = (
                pg_insert(SystemFlagRow)
                .values(
                    key=key,
                    bool_value=bool_value,
                    updated_by=updated_by,
                    reason=reason,
                )
                .on_conflict_do_update(
                    index_elements=[SystemFlagRow.key],
                    set_={
                        "bool_value": bool_value,
                        "updated_by": updated_by,
                        "reason": reason,
                        "updated_at": func.now(),
                    },
                )
                .returning(SystemFlagRow)
            )
            result = await session.execute(stmt)
            row = result.scalar_one()
            record = self._to_record(row)
            if on_before_commit is not None:
                ctx_token = _active_audit_session.set((self._session_factory, session))
                try:
                    await on_before_commit(record)
                finally:
                    _active_audit_session.reset(ctx_token)
            await session.commit()
            return record

    @staticmethod
    def _to_record(row: SystemFlagRow) -> SystemFlagRecord:
        return SystemFlagRecord(
            key=row.key,
            bool_value=row.bool_value,
            updated_by=row.updated_by,
            reason=row.reason,
            updated_at=row.updated_at,
        )
