from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol

from sqlalchemy import func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ubot.control.models import (
    ActorRole,
    ApprovalRecord,
    ApprovalStatus,
    AuditPlane,
    AuditSpan,
    AuditStatus,
    RiskLevel,
    UserRecord,
)
from ubot.db.tables import ApprovalRow, AuditSpanRow, ExecutionTokenRow, UserRow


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

    async def consume_atomically(self, jti: str) -> TokenConsumeOutcome: ...


class AuditSpanRepository(Protocol):
    async def append(self, span: AuditSpan) -> AuditSpan: ...

    async def list_by_trace(self, trace_id: str) -> list[AuditSpan]: ...


class ApprovalRepository(Protocol):
    async def create(self, record: ApprovalRecord) -> ApprovalRecord: ...

    async def get(self, approval_id: str) -> ApprovalRecord | None: ...

    async def list_approvals(
        self,
        *,
        status: ApprovalStatus | None = None,
    ) -> list[ApprovalRecord]: ...

    async def expire_overdue(self) -> int: ...

    async def transition_pending_to_token_issued(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
    ) -> ApprovalRecord | None: ...

    async def transition_pending_to_approved(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
    ) -> ApprovalRecord | None: ...

    async def transition_approved_to_token_issued(
        self,
        approval_id: str,
    ) -> ApprovalRecord | None: ...

    async def transition_pending_to_rejected(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
        reason: str,
    ) -> ApprovalRecord | None: ...

    async def transition_approved_to_revoked(
        self,
        approval_id: str,
        *,
        revoker_actor_id: str,
        reason: str,
    ) -> ApprovalRecord | None: ...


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

    async def consume_atomically(self, jti: str) -> TokenConsumeOutcome:
        async with self._session_factory() as session:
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
            await session.commit()
            if consumed_jti is not None:
                return TokenConsumeOutcome(consumed=True, error_code=None)

            inspect = await session.execute(
                select(
                    ExecutionTokenRow.consumed_at,
                    ExecutionTokenRow.expires_at,
                    func.now().label("db_now"),
                ).where(ExecutionTokenRow.jti == jti)
            )
            row = inspect.first()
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
    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def append(self, span: AuditSpan) -> AuditSpan:
        async with self._session_factory() as session:
            row = AuditSpanRow(
                id=span.id,
                trace_id=span.trace_id,
                parent_span_id=span.parent_span_id,
                plane=span.plane.value,
                action=span.action,
                actor_id=span.actor_id,
                plugin_id=span.plugin_id,
                tool_name=span.tool_name,
                skill_id=span.skill_id,
                status=span.status.value,
                payload_json=span.payload_json,
                created_at=span.created_at,
            )
            session.add(row)
            await session.commit()
            await session.refresh(row)
            return self._to_model(row)

    async def list_by_trace(self, trace_id: str) -> list[AuditSpan]:
        async with self._session_factory() as session:
            result = await session.execute(
                select(AuditSpanRow)
                .where(AuditSpanRow.trace_id == trace_id)
                .order_by(AuditSpanRow.created_at.asc(), AuditSpanRow.id.asc())
            )
            return [self._to_model(row) for row in result.scalars().all()]

    @staticmethod
    def _to_model(row: AuditSpanRow) -> AuditSpan:
        return AuditSpan(
            id=row.id,
            trace_id=row.trace_id,
            parent_span_id=row.parent_span_id,
            plane=AuditPlane(row.plane),
            action=row.action,
            actor_id=row.actor_id,
            plugin_id=row.plugin_id,
            tool_name=row.tool_name,
            skill_id=row.skill_id,
            status=AuditStatus(row.status),
            payload_json=row.payload_json,
            created_at=row.created_at,
        )


class PostgresApprovalRepository:
    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def create(self, record: ApprovalRecord) -> ApprovalRecord:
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

    async def transition_pending_to_token_issued(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
    ) -> ApprovalRecord | None:
        async with self._session_factory() as session:
            stmt = (
                update(ApprovalRow)
                .where(
                    ApprovalRow.id == approval_id,
                    ApprovalRow.status == ApprovalStatus.PENDING.value,
                    ApprovalRow.expires_at > func.now(),
                )
                .values(
                    status=ApprovalStatus.TOKEN_ISSUED.value,
                    approved_by=approver_actor_id,
                    updated_at=func.now(),
                )
                .returning(ApprovalRow)
            )
            result = await session.execute(stmt)
            row = result.scalar_one_or_none()
            await session.commit()
            return self._to_model(row) if row is not None else None

    async def transition_pending_to_approved(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
    ) -> ApprovalRecord | None:
        async with self._session_factory() as session:
            stmt = (
                update(ApprovalRow)
                .where(
                    ApprovalRow.id == approval_id,
                    ApprovalRow.status == ApprovalStatus.PENDING.value,
                    ApprovalRow.expires_at > func.now(),
                )
                .values(
                    status=ApprovalStatus.APPROVED.value,
                    approved_by=approver_actor_id,
                    updated_at=func.now(),
                )
                .returning(ApprovalRow)
            )
            result = await session.execute(stmt)
            row = result.scalar_one_or_none()
            await session.commit()
            return self._to_model(row) if row is not None else None

    async def transition_approved_to_token_issued(
        self,
        approval_id: str,
    ) -> ApprovalRecord | None:
        async with self._session_factory() as session:
            stmt = (
                update(ApprovalRow)
                .where(
                    ApprovalRow.id == approval_id,
                    ApprovalRow.status == ApprovalStatus.APPROVED.value,
                    ApprovalRow.expires_at > func.now(),
                    or_(ApprovalRow.window_start.is_(None), ApprovalRow.window_start <= func.now()),
                    or_(ApprovalRow.window_end.is_(None), ApprovalRow.window_end >= func.now()),
                )
                .values(
                    status=ApprovalStatus.TOKEN_ISSUED.value,
                    updated_at=func.now(),
                )
                .returning(ApprovalRow)
            )
            result = await session.execute(stmt)
            row = result.scalar_one_or_none()
            await session.commit()
            return self._to_model(row) if row is not None else None

    async def transition_pending_to_rejected(
        self,
        approval_id: str,
        *,
        approver_actor_id: str,
        reason: str,
    ) -> ApprovalRecord | None:
        async with self._session_factory() as session:
            stmt = (
                update(ApprovalRow)
                .where(
                    ApprovalRow.id == approval_id,
                    ApprovalRow.status == ApprovalStatus.PENDING.value,
                    ApprovalRow.expires_at > func.now(),
                )
                .values(
                    status=ApprovalStatus.REJECTED.value,
                    approved_by=approver_actor_id,
                    reject_reason=reason,
                    updated_at=func.now(),
                )
                .returning(ApprovalRow)
            )
            result = await session.execute(stmt)
            row = result.scalar_one_or_none()
            await session.commit()
            return self._to_model(row) if row is not None else None

    async def transition_approved_to_revoked(
        self,
        approval_id: str,
        *,
        revoker_actor_id: str,
        reason: str,
    ) -> ApprovalRecord | None:
        async with self._session_factory() as session:
            stmt = (
                update(ApprovalRow)
                .where(
                    ApprovalRow.id == approval_id,
                    ApprovalRow.status == ApprovalStatus.APPROVED.value,
                    ApprovalRow.expires_at > func.now(),
                )
                .values(
                    status=ApprovalStatus.REVOKED.value,
                    approved_by=revoker_actor_id,
                    reject_reason=reason,
                    updated_at=func.now(),
                )
                .returning(ApprovalRow)
            )
            result = await session.execute(stmt)
            row = result.scalar_one_or_none()
            await session.commit()
            return self._to_model(row) if row is not None else None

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
