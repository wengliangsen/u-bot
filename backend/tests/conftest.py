from __future__ import annotations

import os
from collections.abc import AsyncIterator

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from ubot.db.engine import (
    configure_windows_event_loop,
    create_db_engine,
    create_session_factory,
)

configure_windows_event_loop()

TEST_DATABASE_URL = os.environ.get(
    "UBOT_TEST_DATABASE_URL",
    "postgresql+psycopg://ubot:ubot@localhost:5432/ubot_test",
)
TEST_HMAC_SECRET = "test-hmac-secret-key-at-least-32-bytes-long!"
TEST_JWT_SECRET = "test-jwt-secret-key-at-least-32-bytes-long!!"


@pytest.fixture
async def db_engine() -> AsyncIterator[AsyncEngine]:
    engine = create_db_engine(TEST_DATABASE_URL)
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "TRUNCATE TABLE audit_spans, execution_tokens, approvals, "
                "secrets, system_flags, incidents, assets, users CASCADE"
            )
        )
    try:
        yield engine
    finally:
        await engine.dispose()


@pytest.fixture
def session_factory(db_engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    return create_session_factory(db_engine)
