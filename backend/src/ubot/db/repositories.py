from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ubot.control.models import ActorRole, AuditPlane, AuditSpan, AuditStatus, UserRecord
from ubot.db.tables import AuditSpanRow, ExecutionTokenRow, UserRow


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
