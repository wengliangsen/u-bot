from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from tests.conftest import TEST_DATABASE_URL

BACKEND_DIR = Path(__file__).resolve().parents[1]


def _run_alembic(*args: str) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env["UBOT_DATABASE_URL"] = TEST_DATABASE_URL
    return subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=str(BACKEND_DIR),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )


def test_ops_tables_migration_is_repeatable_and_defines_m0_schema() -> None:
    """Alembic downgrade -> upgrade -> upgrade must cleanly create assets & incidents."""
    try:
        down = _run_alembic("downgrade", "0004_m0_system_flags")
        assert down.returncode == 0, f"downgrade failed:\n{down.stdout}\n{down.stderr}"

        up1 = _run_alembic("upgrade", "head")
        assert up1.returncode == 0, f"first upgrade failed:\n{up1.stdout}\n{up1.stderr}"

        up2 = _run_alembic("upgrade", "head")
        assert up2.returncode == 0, f"repeated upgrade failed:\n{up2.stdout}\n{up2.stderr}"

        current = _run_alembic("current")
        assert current.returncode == 0, current.stderr
        assert "0005_m0_ops_tables" in current.stdout
    finally:
        _run_alembic("upgrade", "head")


async def test_assets_and_incidents_tables_persist_hierarchy_and_constraints(
    db_engine: AsyncEngine,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    from ubot.db.tables import AssetRow, IncidentRow
    from ubot.ops.models import AssetRecord, AssetTier, IncidentRecord, IncidentStatus

    async with db_engine.connect() as conn:
        cols_res = await conn.execute(
            text(
                """
                SELECT table_name, column_name
                FROM information_schema.columns
                WHERE table_schema = current_schema()
                  AND table_name IN ('assets', 'incidents')
                """
            )
        )
        columns_by_table: dict[str, set[str]] = {"assets": set(), "incidents": set()}
        for table_name, column_name in cols_res.all():
            columns_by_table[table_name].add(column_name)

        assert {
            "id",
            "name",
            "asset_type",
            "ip_address",
            "zone",
            "tier",
            "parent_asset_id",
            "secret_ref",
            "meta_json",
            "created_at",
            "updated_at",
        }.issubset(columns_by_table["assets"])
        assert {
            "id",
            "asset_id",
            "title",
            "severity",
            "status",
            "summary",
            "trace_id",
            "opened_at",
            "resolved_at",
        }.issubset(columns_by_table["incidents"])

        idx_res = await conn.execute(
            text(
                """
                SELECT indexname
                FROM pg_indexes
                WHERE schemaname = current_schema()
                  AND tablename IN ('assets', 'incidents')
                """
            )
        )
        indexes = {row[0] for row in idx_res.all()}
        assert "ix_assets_zone_type" in indexes
        assert "ix_incidents_status_opened" in indexes

    parent_model = AssetRecord(
        name="core-nvr-01",
        asset_type="nvr",
        ip_address="10.10.0.10",
        zone="hq-sec",
        tier=AssetTier.P0,
        secret_ref="nvr_hq_admin",
        meta_json={"vendor": "hikvision", "channels": 32},
    )
    child_model = AssetRecord(
        name="cam-gate-01",
        asset_type="camera",
        ip_address="10.10.1.21",
        zone="hq-sec",
        tier=AssetTier.P1,
        parent_asset_id=parent_model.id,
        meta_json={"channel": 1},
    )
    trace_id = str(uuid4())
    incident_model = IncidentRecord(
        asset_id=child_model.id,
        title="Camera RTSP stream unreachable",
        severity="P1",
        status=IncidentStatus.OPEN,
        summary="Consecutive L2 RTSP probe failures",
        trace_id=trace_id,
    )

    async with session_factory() as session:
        session.add(
            AssetRow(
                id=parent_model.id,
                name=parent_model.name,
                asset_type=parent_model.asset_type,
                ip_address=parent_model.ip_address,
                zone=parent_model.zone,
                tier=parent_model.tier.value,
                parent_asset_id=parent_model.parent_asset_id,
                secret_ref=parent_model.secret_ref,
                meta_json=parent_model.meta_json,
            )
        )
        await session.flush()
        session.add(
            AssetRow(
                id=child_model.id,
                name=child_model.name,
                asset_type=child_model.asset_type,
                ip_address=child_model.ip_address,
                zone=child_model.zone,
                tier=child_model.tier.value,
                parent_asset_id=child_model.parent_asset_id,
                secret_ref=child_model.secret_ref,
                meta_json=child_model.meta_json,
            )
        )
        await session.flush()
        session.add(
            IncidentRow(
                id=incident_model.id,
                asset_id=incident_model.asset_id,
                title=incident_model.title,
                severity=incident_model.severity,
                status=incident_model.status.value,
                summary=incident_model.summary,
                trace_id=incident_model.trace_id,
            )
        )
        await session.commit()

    async with session_factory() as session:
        loaded_child = (
            await session.execute(select(AssetRow).where(AssetRow.id == child_model.id))
        ).scalar_one()
        assert loaded_child.parent_asset_id == parent_model.id
        assert loaded_child.tier == "P1"

        loaded_incident = (
            await session.execute(select(IncidentRow).where(IncidentRow.id == incident_model.id))
        ).scalar_one()
        assert loaded_incident.asset_id == child_model.id
        assert loaded_incident.status == "OPEN"
        assert loaded_incident.trace_id == trace_id

        # Deleting the asset sets incident.asset_id = NULL rather than losing audit/incident history
        await session.delete(loaded_child)
        await session.commit()

    async with session_factory() as session:
        preserved_incident = (
            await session.execute(select(IncidentRow).where(IncidentRow.id == incident_model.id))
        ).scalar_one()
        assert preserved_incident.asset_id is None

        # Invalid tier is blocked by DB check constraint
        session.add(
            AssetRow(
                id=str(uuid4()),
                name="bad-tier-asset",
                asset_type="server",
                zone="hq",
                tier="P9",
                meta_json={},
            )
        )
        with pytest.raises(IntegrityError):
            await session.commit()
        await session.rollback()

        # Invalid incident status is blocked by DB check constraint
        session.add(
            IncidentRow(
                id=str(uuid4()),
                title="bad-status-incident",
                severity="P2",
                status="CLOSED_INVALID",
            )
        )
        with pytest.raises(IntegrityError):
            await session.commit()
        await session.rollback()


def test_ops_models_reject_pg_unsafe_ids_and_self_parent_asset() -> None:
    from pydantic import ValidationError

    from ubot.ops.models import AssetRecord, IncidentRecord

    child = AssetRecord(
        id="asset-child-1",
        name="cam-01",
        asset_type="camera",
        zone="hq",
        parent_asset_id="asset-parent-1",
    )
    assert child.parent_asset_id == "asset-parent-1"

    with pytest.raises(ValidationError):
        AssetRecord(
            id="asset-self-1",
            name="core-sw",
            asset_type="switch",
            zone="hq",
            parent_asset_id="asset-self-1",
        )

    for bad_val in ("bad\x00id", "bad\ud800id"):
        with pytest.raises(ValidationError):
            AssetRecord(id=bad_val, name="sw", asset_type="switch", zone="hq")
        with pytest.raises(ValidationError):
            AssetRecord(
                id="asset-ok",
                name="sw",
                asset_type="switch",
                zone="hq",
                parent_asset_id=bad_val,
            )
        with pytest.raises(ValidationError):
            IncidentRecord(id=bad_val, title="link down", severity="P1")
        with pytest.raises(ValidationError):
            IncidentRecord(id="inc-ok", asset_id=bad_val, title="link down", severity="P1")
