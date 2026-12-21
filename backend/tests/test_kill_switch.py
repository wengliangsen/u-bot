from __future__ import annotations

import asyncio
import contextlib
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from tests.conftest import TEST_HMAC_SECRET
from ubot.config import AllowedPluginConfig
from ubot.control.approvals import ApprovalService
from ubot.control.errors import SecurityError
from ubot.control.hashing import compute_intent_sha256
from ubot.control.kill_switch import KillSwitchService
from ubot.control.models import (
    ActionIntent,
    ApprovalStatus,
    AuditPlane,
    AuditSpan,
    AuditStatus,
    PolicyVerdict,
)
from ubot.control.policy import PolicyEngine
from ubot.control.redactor import REDACTED_PLACEHOLDER
from ubot.control.tokens import ExecutionTokenService
from ubot.db.repositories import (
    PostgresApprovalRepository,
    PostgresAuditSpanRepository,
    PostgresExecutionTokenRepository,
    PostgresSystemFlagRepository,
)
from ubot.execution.plugin_host import PluginHost, compute_plugin_sha256
from ubot.execution.tool_bus import ToolBus


async def test_kill_switch_persists_in_postgres_redacts_reason_and_audits(
    db_engine: AsyncEngine,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    flag_repo = PostgresSystemFlagRepository(session_factory)
    audit_repo = PostgresAuditSpanRepository(session_factory)
    ks = KillSwitchService(flag_repo=flag_repo, audit_repo=audit_repo)

    # 1. Default state is inactive when no row exists
    initial = await ks.get_state()
    assert initial.active is False
    assert initial.reason is None
    assert initial.updated_by is None
    assert await ks.is_active() is False

    # 2. Blank reason rejected
    with pytest.raises(ValueError, match="reason"):
        await ks.set_state(active=True, actor_id="user:admin", reason="   ")

    # 3. Enable persists to DB and redacts credentials in reason + AuditSpan
    enabled = await ks.set_state(
        active=True,
        actor_id="user:admin",
        reason="异常流量告警 Authorization Bearer top_secret_token_999",
        trace_id="trace-ks-enable",
    )
    assert enabled.active is True
    assert enabled.updated_by == "user:admin"
    assert enabled.updated_at is not None
    assert "top_secret_token_999" not in (enabled.reason or "")
    assert REDACTED_PLACEHOLDER in (enabled.reason or "")

    # Verify DB row directly and verify a fresh KillSwitchService instance sees active=True
    async with db_engine.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT bool_value, updated_by, reason FROM system_flags "
                    "WHERE key = 'kill_switch'"
                )
            )
        ).first()
    assert row is not None
    assert row[0] is True
    assert row[1] == "user:admin"
    assert "top_secret_token_999" not in str(row[2])

    fresh_ks = KillSwitchService(
        flag_repo=PostgresSystemFlagRepository(session_factory),
        audit_repo=audit_repo,
    )
    assert await fresh_ks.is_active() is True

    enable_spans = await audit_repo.list_by_trace("trace-ks-enable")
    assert len(enable_spans) == 1
    assert enable_spans[0].plane is AuditPlane.CONTROL
    assert enable_spans[0].action == "kill_switch.enable"
    assert enable_spans[0].actor_id == "user:admin"
    assert enable_spans[0].status is AuditStatus.COMPLETED
    assert enable_spans[0].payload_json["active"] is True
    assert "top_secret_token_999" not in str(enable_spans[0].payload_json)

    # 4. Disable updates DB row and records disable audit span
    disabled = await fresh_ks.set_state(
        active=False,
        actor_id="user:admin",
        reason="故障已收敛，恢复写操作",
        trace_id="trace-ks-disable",
    )
    assert disabled.active is False
    assert disabled.reason == "故障已收敛，恢复写操作"
    assert await ks.is_active() is False

    disable_spans = await audit_repo.list_by_trace("trace-ks-disable")
    assert len(disable_spans) == 1
    assert disable_spans[0].action == "kill_switch.disable"
    assert disable_spans[0].payload_json["active"] is False


async def test_kill_switch_dual_blocks_write_in_policy_approval_and_tool_bus_but_allows_read(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    project_root = Path(__file__).resolve().parents[2]
    demo_dir = project_root / "plugins" / "demo-ops"

    host = PluginHost()
    host.load_from_directories(
        [project_root / "plugins"],
        {"demo-ops": AllowedPluginConfig(sha256=compute_plugin_sha256(demo_dir))},
    )
    flag_repo = PostgresSystemFlagRepository(session_factory)
    audit_repo = PostgresAuditSpanRepository(session_factory)
    token_repo = PostgresExecutionTokenRepository(session_factory)
    approval_repo = PostgresApprovalRepository(session_factory)

    kill_switch = KillSwitchService(flag_repo=flag_repo, audit_repo=audit_repo)
    token_service = ExecutionTokenService(
        hmac_secret=TEST_HMAC_SECRET,
        token_repo=token_repo,
        default_ttl_sec=60,
    )
    approval_service = ApprovalService(
        approval_repo=approval_repo,
        token_service=token_service,
        audit_repo=audit_repo,
        kill_switch=kill_switch,
    )
    policy_engine = PolicyEngine(
        plugin_host=host,
        token_service=token_service,
        audit_repo=audit_repo,
        approval_service=approval_service,
        kill_switch=kill_switch,
    )
    tool_bus = ToolBus(
        plugin_host=host,
        token_service=token_service,
        token_repo=token_repo,
        audit_repo=audit_repo,
        kill_switch=kill_switch,
    )

    # Mint a valid write token & create a pending approval BEFORE enabling KillSwitch
    pre_token_intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "pre-issued-svc"},
    )
    pre_issued_token, _ = await token_service.issue(
        pre_token_intent,
        intent_sha256=compute_intent_sha256(pre_token_intent),
    )

    pending_intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "queued-svc"},
    )
    pending_decision = await policy_engine.evaluate(pending_intent)
    assert pending_decision.verdict is PolicyVerdict.REQUIRE_APPROVAL
    assert pending_decision.approval_id is not None

    # Enable global KillSwitch
    await kill_switch.set_state(
        active=True,
        actor_id="user:admin",
        reason="核心交换机异常波动，紧急止血",
    )

    # 1. PolicyEngine immediately denies new write intent (no new Approval created)
    blocked_write = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "blocked-svc"},
    )
    blocked_decision = await policy_engine.evaluate(blocked_write)
    assert blocked_decision.verdict is PolicyVerdict.DENY
    assert blocked_decision.reason_code == "KILL_SWITCH_ACTIVE"
    assert blocked_decision.approval_id is None
    blocked_spans = await audit_repo.list_by_trace(blocked_write.trace_id)
    assert any(
        s.plane is AuditPlane.CONTROL
        and s.status is AuditStatus.DENIED
        and s.payload_json.get("reason_code") == "KILL_SWITCH_ACTIVE"
        for s in blocked_spans
    )

    # 2. ApprovalService refuses approving PENDING write approval while KillSwitch is active,
    #    keeping the Approval in PENDING state
    with pytest.raises(SecurityError) as exc_appr:
        await approval_service.approve_and_issue_token(
            pending_decision.approval_id,
            approver_actor_id="user:admin",
        )
    assert exc_appr.value.error_code == "KILL_SWITCH_ACTIVE"
    assert exc_appr.value.status_code == 503
    still_pending = await approval_service.get(pending_decision.approval_id)
    assert still_pending is not None and still_pending.status is ApprovalStatus.PENDING

    # 3. ToolBus blocks pre-issued unconsumed write ExecutionToken with 503 KILL_SWITCH_ACTIVE
    with pytest.raises(SecurityError) as exc_bus:
        await tool_bus.execute(pre_token_intent, pre_issued_token)
    assert exc_bus.value.error_code == "KILL_SWITCH_ACTIVE"
    assert exc_bus.value.status_code == 503
    bus_spans = await audit_repo.list_by_trace(pre_token_intent.trace_id)
    assert any(
        s.plane is AuditPlane.EXECUTION
        and s.status is AuditStatus.DENIED
        and s.payload_json.get("error_code") == "KILL_SWITCH_ACTIVE"
        for s in bus_spans
    )

    # 4. Read tool (ping_asset) remains fully allowed while KillSwitch is active
    read_intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="ping_asset",
        arguments={"target": "10.0.0.1"},
    )
    read_decision = await policy_engine.evaluate(read_intent)
    assert read_decision.verdict is PolicyVerdict.ALLOW
    assert read_decision.execution_token is not None
    read_out = await tool_bus.execute(read_intent, read_decision.execution_token)
    assert read_out["reachable"] is True

    # 5. Once KillSwitch is disabled, previously pending approval can be approved & executed
    await kill_switch.set_state(
        active=False,
        actor_id="user:admin",
        reason="故障解除，恢复运维写操作",
    )
    claimed, verified_intent, tok = await approval_service.approve_and_issue_token(
        pending_decision.approval_id,
        approver_actor_id="user:admin",
    )
    assert claimed.status is ApprovalStatus.TOKEN_ISSUED
    resumed_out = await tool_bus.execute(verified_intent, tok)
    assert resumed_out["service_name"] == "queued-svc"
    assert resumed_out["status"] == "restarted"


async def test_kill_switch_first_enable_serializes_with_inflight_approval_and_token_consume(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """First-time KillSwitch enable on an empty system_flags table must serialize with writes."""
    project_root = Path(__file__).resolve().parents[2]
    demo_dir = project_root / "plugins" / "demo-ops"

    host = PluginHost()
    host.load_from_directories(
        [project_root / "plugins"],
        {"demo-ops": AllowedPluginConfig(sha256=compute_plugin_sha256(demo_dir))},
    )
    flag_repo = PostgresSystemFlagRepository(session_factory)
    base_audit = PostgresAuditSpanRepository(session_factory)
    token_repo = PostgresExecutionTokenRepository(session_factory)
    approval_repo = PostgresApprovalRepository(session_factory)
    ks = KillSwitchService(flag_repo=flag_repo, audit_repo=base_audit)
    token_service = ExecutionTokenService(
        hmac_secret=TEST_HMAC_SECRET,
        token_repo=token_repo,
        default_ttl_sec=60,
    )

    # Part A: concurrent set_state(active=True) must block while claim_and_record_token is open
    approve_race_results: list[str] = []

    class RacingAuditRepo:
        async def append(self, span: AuditSpan) -> AuditSpan:
            if span.action == "approval.approve":
                try:
                    await asyncio.wait_for(
                        ks.set_state(
                            active=True,
                            actor_id="user:admin",
                            reason="emergency stop during approve",
                        ),
                        timeout=0.4,
                    )
                    approve_race_results.append("COMMITTED_DURING_TX")
                except TimeoutError:
                    approve_race_results.append("BLOCKED_BY_LOCK")
            return await base_audit.append(span)

        async def list_by_trace(self, trace_id: str) -> list[AuditSpan]:
            return await base_audit.list_by_trace(trace_id)

    approval_service = ApprovalService(
        approval_repo=approval_repo,
        token_service=token_service,
        audit_repo=RacingAuditRepo(),
        kill_switch=ks,
    )
    policy_engine = PolicyEngine(
        plugin_host=host,
        token_service=token_service,
        audit_repo=base_audit,
        approval_service=approval_service,
        kill_switch=ks,
    )
    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "edge-proxy"},
    )
    decision = await policy_engine.evaluate(intent)
    assert decision.approval_id is not None

    await approval_service.approve_and_issue_token(
        decision.approval_id,
        approver_actor_id="user:admin",
    )
    assert approve_race_results == ["BLOCKED_BY_LOCK"]
    assert await ks.is_active() is False

    # Part B: concurrent set_state(active=True) must block while consume_atomically is open
    _, claims = await token_service.issue(
        intent,
        intent_sha256=compute_intent_sha256(intent),
    )
    consume_race_results: list[str] = []

    class RacingSessionWrapper:
        def __init__(self, inner: AsyncSession) -> None:
            self._inner = inner

        async def __aenter__(self) -> RacingSessionWrapper:
            self._s = await self._inner.__aenter__()
            return self

        async def __aexit__(self, *args: object) -> object:
            return await self._inner.__aexit__(*args)

        async def execute(self, *args: object, **kwargs: object) -> object:
            return await self._s.execute(*args, **kwargs)  # type: ignore[arg-type]

        async def rollback(self) -> None:
            await self._s.rollback()

        async def commit(self) -> None:
            try:
                await asyncio.wait_for(
                    ks.set_state(
                        active=True,
                        actor_id="user:admin",
                        reason="emergency stop during consume",
                    ),
                    timeout=0.4,
                )
                consume_race_results.append("COMMITTED_DURING_TX")
            except TimeoutError:
                consume_race_results.append("BLOCKED_BY_LOCK")
            await self._s.commit()

    racing_token_repo = PostgresExecutionTokenRepository(
        lambda: RacingSessionWrapper(session_factory())  # type: ignore[arg-type,return-value]
    )
    outcome = await racing_token_repo.consume_atomically(
        claims.jti,
        reject_if_kill_switch_active=True,
    )
    assert consume_race_results == ["BLOCKED_BY_LOCK"]
    assert outcome.consumed is True
    assert outcome.error_code is None
    assert await ks.is_active() is False


async def test_consume_atomically_never_misclassifies_kill_switch_flip_as_token_invalid(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """Quick KillSwitch toggle during consume_atomically must never yield TOKEN_INVALID."""
    flag_repo = PostgresSystemFlagRepository(session_factory)
    audit_repo = PostgresAuditSpanRepository(session_factory)
    token_repo = PostgresExecutionTokenRepository(session_factory)
    ks = KillSwitchService(flag_repo=flag_repo, audit_repo=audit_repo)
    token_service = ExecutionTokenService(
        hmac_secret=TEST_HMAC_SECRET,
        token_repo=token_repo,
        default_ttl_sec=60,
    )
    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "edge-proxy"},
    )
    _, claims = await token_service.issue(
        intent,
        intent_sha256=compute_intent_sha256(intent),
    )

    class FlipSessionWrapper:
        def __init__(self, inner: AsyncSession) -> None:
            self._inner = inner

        async def __aenter__(self) -> FlipSessionWrapper:
            self._s = await self._inner.__aenter__()
            return self

        async def __aexit__(self, *args: object) -> object:
            return await self._inner.__aexit__(*args)

        async def execute(self, stmt: object, *args: object, **kwargs: object) -> object:
            if "UPDATE execution_tokens" in str(stmt):
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(
                        ks.set_state(
                            active=True,
                            actor_id="user:admin",
                            reason="brief emergency stop",
                        ),
                        timeout=0.3,
                    )
            return await self._s.execute(stmt, *args, **kwargs)  # type: ignore[arg-type]

        async def rollback(self) -> None:
            await self._s.rollback()

        async def commit(self) -> None:
            await self._s.commit()
            if await ks.is_active():
                await ks.set_state(
                    active=False,
                    actor_id="user:admin",
                    reason="cleared right after",
                )

    flip_repo = PostgresExecutionTokenRepository(
        lambda: FlipSessionWrapper(session_factory())  # type: ignore[arg-type,return-value]
    )
    outcome = await flip_repo.consume_atomically(
        claims.jti,
        reject_if_kill_switch_active=True,
    )
    assert outcome.error_code != "TOKEN_INVALID"
    assert outcome.consumed is True or outcome.error_code == "KILL_SWITCH_ACTIVE"


