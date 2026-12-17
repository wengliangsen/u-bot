from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from tests.conftest import TEST_HMAC_SECRET
from ubot.agents.approver import ApproverAgent
from ubot.config import AllowedPluginConfig
from ubot.control.approvals import ApprovalService
from ubot.control.errors import SecurityError
from ubot.control.hashing import compute_intent_sha256
from ubot.control.models import (
    ActionIntent,
    ApprovalStatus,
    AuditSpan,
    AuditStatus,
    PolicyVerdict,
    RiskLevel,
)
from ubot.control.policy import PolicyEngine
from ubot.control.tokens import ExecutionTokenService
from ubot.db.repositories import (
    PostgresApprovalRepository,
    PostgresAuditSpanRepository,
    PostgresExecutionTokenRepository,
)
from ubot.db.tables import ExecutionTokenRow
from ubot.execution.plugin_host import PluginHost, compute_plugin_sha256
from ubot.execution.tool_bus import ToolBus

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEMO_PLUGIN_DIR = PROJECT_ROOT / "plugins" / "demo-ops"


async def _build_approval_kernel(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    approval_ttl_sec: int = 1800,
    token_ttl_sec: int = 60,
    plugin_host: PluginHost | None = None,
) -> tuple[
    PluginHost,
    ExecutionTokenService,
    PostgresApprovalRepository,
    ApprovalService,
    PolicyEngine,
    ToolBus,
    PostgresAuditSpanRepository,
]:
    if plugin_host is None:
        demo_hash = compute_plugin_sha256(DEMO_PLUGIN_DIR)
        plugin_host = PluginHost()
        plugin_host.load_from_directories(
            [PROJECT_ROOT / "plugins"],
            {"demo-ops": AllowedPluginConfig(sha256=demo_hash)},
        )

    token_repo = PostgresExecutionTokenRepository(session_factory)
    audit_repo = PostgresAuditSpanRepository(session_factory)
    approval_repo = PostgresApprovalRepository(session_factory)
    token_service = ExecutionTokenService(
        hmac_secret=TEST_HMAC_SECRET,
        token_repo=token_repo,
        default_ttl_sec=token_ttl_sec,
    )
    approval_service = ApprovalService(
        approval_repo=approval_repo,
        token_service=token_service,
        audit_repo=audit_repo,
        default_ttl_sec=approval_ttl_sec,
    )
    policy_engine = PolicyEngine(
        plugin_host=plugin_host,
        token_service=token_service,
        audit_repo=audit_repo,
        approval_service=approval_service,
    )
    tool_bus = ToolBus(
        plugin_host=plugin_host,
        token_service=token_service,
        token_repo=token_repo,
        audit_repo=audit_repo,
    )
    return (
        plugin_host,
        token_service,
        approval_repo,
        approval_service,
        policy_engine,
        tool_bus,
        audit_repo,
    )


def test_approver_agent_is_advisory_only() -> None:
    agent = ApproverAgent()
    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "nvr-gateway"},
    )
    summary = agent.summarize_risk(intent, RiskLevel.WRITE_CONFIRM)
    assert "demo-ops" in summary
    assert "restart_demo_service" in summary
    assert "nvr-gateway" in summary
    assert "write_confirm" in summary
    assert not hasattr(agent, "approve")
    assert not hasattr(agent, "issue")


async def test_write_confirm_creates_pending_approval_and_executes_once(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    _, _, _, approval_service, policy_engine, tool_bus, _ = await _build_approval_kernel(
        session_factory
    )
    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "nvr-gateway"},
    )

    decision = await policy_engine.evaluate(intent)
    assert decision.verdict is PolicyVerdict.REQUIRE_APPROVAL
    assert decision.risk_level is RiskLevel.WRITE_CONFIRM
    assert decision.execution_token is None
    assert decision.approval_id is not None
    assert decision.intent_sha256 == compute_intent_sha256(intent)

    # Concurrent double-approval: at most 1 succeeds and issues 1 token
    results = await asyncio.gather(
        *(
            approval_service.approve_and_issue_token(
                decision.approval_id,
                approver_actor_id="user:admin",
            )
            for _ in range(4)
        ),
        return_exceptions=True,
    )
    successes = [r for r in results if isinstance(r, tuple)]
    conflicts = [
        r
        for r in results
        if isinstance(r, SecurityError) and r.error_code == "APPROVAL_INVALID_STATE"
    ]
    assert len(successes) == 1
    assert len(conflicts) == 3

    approved_record, approved_intent, token_str = successes[0]
    assert approved_record.status is ApprovalStatus.TOKEN_ISSUED
    assert approved_record.approved_by == "user:admin"

    # Concurrent 5-way replay of the single write ExecutionToken against PostgreSQL
    exec_results = await asyncio.gather(
        *(tool_bus.execute(approved_intent, token_str) for _ in range(5)),
        return_exceptions=True,
    )
    exec_ok = [r for r in exec_results if isinstance(r, dict)]
    exec_replayed = [
        r for r in exec_results if isinstance(r, SecurityError) and r.error_code == "TOKEN_REPLAYED"
    ]
    assert len(exec_ok) == 1
    assert len(exec_replayed) == 4
    assert exec_ok[0]["service_name"] == "nvr-gateway"
    assert exec_ok[0]["status"] == "restarted"


async def test_rejected_and_expired_approvals_cannot_issue_token(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    _, _, _, approval_service, policy_engine, _, _ = await _build_approval_kernel(session_factory)

    # 1. Reject blocks subsequent approval
    intent_reject = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "edge-proxy"},
    )
    d1 = await policy_engine.evaluate(intent_reject)
    assert d1.approval_id is not None

    rejected = await approval_service.reject(
        d1.approval_id,
        approver_actor_id="user:admin",
        reason="维护窗口外禁止重启",
    )
    assert rejected.status is ApprovalStatus.REJECTED
    assert rejected.reject_reason == "维护窗口外禁止重启"

    with pytest.raises(SecurityError) as exc_after_reject:
        await approval_service.approve_and_issue_token(
            d1.approval_id,
            approver_actor_id="user:admin",
        )
    assert exc_after_reject.value.error_code == "APPROVAL_INVALID_STATE"

    # 2. Expired approval auto-transitions to EXPIRED and cannot be approved
    expired_record = await approval_service.create_pending(
        ActionIntent(
            actor_id="user:operator",
            plugin_id="demo-ops",
            tool_name="restart_demo_service",
            arguments={"service_name": "stale-svc"},
        ),
        risk_level=RiskLevel.WRITE_CONFIRM,
        risk_summary="stale summary",
        expires_at=datetime.now(UTC) - timedelta(seconds=10),
    )
    with pytest.raises(SecurityError) as exc_expired:
        await approval_service.approve_and_issue_token(
            expired_record.id,
            approver_actor_id="user:admin",
        )
    assert exc_expired.value.error_code == "APPROVAL_EXPIRED"

    refreshed = await approval_service.get(expired_record.id)
    assert refreshed is not None
    assert refreshed.status is ApprovalStatus.EXPIRED


async def test_write_locked_approval_supports_window_and_revoke(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    _, _, _, approval_service, _, _, _ = await _build_approval_kernel(session_factory)
    now = datetime.now(UTC)

    # Future window -> approve keeps APPROVED, issuing before window is rejected
    locked = await approval_service.create_pending(
        ActionIntent(
            actor_id="user:operator",
            plugin_id="demo-ops",
            tool_name="restart_demo_service",
            arguments={"service_name": "core-sw"},
        ),
        risk_level=RiskLevel.WRITE_LOCKED,
        risk_summary="locked change",
        window_start=now + timedelta(hours=1),
        window_end=now + timedelta(hours=2),
        expires_at=now + timedelta(hours=3),
    )
    # Calling immediate write_confirm approve_and_issue_token on write_locked is rejected
    with pytest.raises(SecurityError) as exc_locked_bypass:
        await approval_service.approve_and_issue_token(
            locked.id,
            approver_actor_id="user:admin",
        )
    assert exc_locked_bypass.value.error_code == "APPROVAL_REQUIRES_LOCKED_FLOW"

    approved = await approval_service.approve_locked(locked.id, approver_actor_id="user:admin")
    assert approved.status is ApprovalStatus.APPROVED

    with pytest.raises(SecurityError) as exc_window:
        await approval_service.issue_token_for_approved(locked.id, requester_actor_id="user:admin")
    assert exc_window.value.error_code == "APPROVAL_OUTSIDE_WINDOW"

    # Revoking preserves original approved_by and blocks future issuance
    revoked = await approval_service.revoke(
        locked.id,
        revoker_actor_id="user:secops",
        reason="变更取消",
    )
    assert revoked.status is ApprovalStatus.REVOKED
    assert revoked.approved_by == "user:admin"
    assert revoked.reject_reason is not None and "user:secops" in revoked.reject_reason

    with pytest.raises(SecurityError) as exc_revoked:
        await approval_service.issue_token_for_approved(locked.id, requester_actor_id="user:admin")
    assert exc_revoked.value.error_code == "APPROVAL_INVALID_STATE"

    # Invalid window (start >= end) is rejected
    with pytest.raises(ValueError, match="window_start"):
        await approval_service.create_pending(
            ActionIntent(
                actor_id="user:operator",
                plugin_id="demo-ops",
                tool_name="restart_demo_service",
                arguments={"service_name": "core-sw"},
            ),
            risk_level=RiskLevel.WRITE_LOCKED,
            window_start=now + timedelta(hours=2),
            window_end=now + timedelta(hours=1),
        )


async def test_write_tool_fail_closed_when_started_audit_fails_never_invokes_handler(
    session_factory: async_sessionmaker[AsyncSession],
    tmp_path: Path,
) -> None:
    marker_file = tmp_path / "write_executed.txt"
    plugins_dir = tmp_path / "plugins"
    plugin_dir = plugins_dir / "write-spy"
    (plugin_dir / "tools").mkdir(parents=True)
    (plugin_dir / "plugin.yaml").write_text(
        "apiVersion: ubot/v1\n"
        "id: write-spy\n"
        "name: Write Spy\n"
        "version: 0.1.0\n"
        "permissions:\n"
        "  write_ops: true\n"
        "tools:\n"
        "  - name: mutate_target\n"
        '    entrypoint: "tools.spy:mutate_target"\n'
        "    risk_level: write_confirm\n",
        encoding="utf-8",
    )
    (plugin_dir / "tools" / "spy.py").write_text(
        "from __future__ import annotations\n"
        "from pathlib import Path\n"
        "from typing import Any\n"
        "async def mutate_target(arguments: dict[str, Any], ctx: Any) -> dict[str, Any]:\n"
        "    Path(arguments['marker']).write_text('EXECUTED', encoding='utf-8')\n"
        "    return {'ok': True}\n",
        encoding="utf-8",
    )

    spy_hash = compute_plugin_sha256(plugin_dir)
    host = PluginHost()
    host.load_from_directories([plugins_dir], {"write-spy": AllowedPluginConfig(sha256=spy_hash)})

    token_repo = PostgresExecutionTokenRepository(session_factory)
    real_audit_repo = PostgresAuditSpanRepository(session_factory)

    class FailingStartedAuditRepo:
        async def append(self, span: AuditSpan) -> AuditSpan:
            if span.status is AuditStatus.STARTED:
                raise RuntimeError("simulated PostgreSQL outage during STARTED audit")
            return await real_audit_repo.append(span)

        async def list_by_trace(self, trace_id: str) -> list[AuditSpan]:
            return await real_audit_repo.list_by_trace(trace_id)

    token_service = ExecutionTokenService(
        hmac_secret=TEST_HMAC_SECRET,
        token_repo=token_repo,
        default_ttl_sec=60,
    )
    failing_bus = ToolBus(
        plugin_host=host,
        token_service=token_service,
        token_repo=token_repo,
        audit_repo=FailingStartedAuditRepo(),
    )

    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="write-spy",
        tool_name="mutate_target",
        arguments={"marker": str(marker_file)},
    )
    token_str, _ = await token_service.issue(intent, intent_sha256=compute_intent_sha256(intent))

    with pytest.raises(SecurityError) as exc:
        await failing_bus.execute(intent, token_str)
    assert exc.value.error_code == "AUDIT_WRITE_FAILED"
    assert exc.value.status_code == 503
    assert not marker_file.exists(), "Write handler MUST NOT run when STARTED audit fails"

    # Token was consumed before audit failure and must NOT be refunded
    with pytest.raises(SecurityError) as exc_replay:
        await failing_bus.execute(intent, token_str)
    assert exc_replay.value.error_code == "TOKEN_REPLAYED"


async def test_write_tool_token_tamper_and_expiry_rejected(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    _, token_service, _, approval_service, policy_engine, tool_bus, _ = (
        await _build_approval_kernel(session_factory)
    )
    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "nvr-gateway"},
    )
    decision = await policy_engine.evaluate(intent)
    assert decision.approval_id is not None

    _, approved_intent, token_str = await approval_service.approve_and_issue_token(
        decision.approval_id,
        approver_actor_id="user:admin",
    )
    tampered = approved_intent.model_copy(update={"arguments": {"service_name": "prod-db"}})
    with pytest.raises(SecurityError) as exc_tamper:
        await tool_bus.execute(tampered, token_str)
    assert exc_tamper.value.error_code == "TOKEN_TAMPERED"

    expired_token, _ = await token_service.issue(
        intent,
        intent_sha256=compute_intent_sha256(intent),
        ttl_sec=-5,
    )
    with pytest.raises(SecurityError) as exc_expired:
        await tool_bus.execute(intent, expired_token)
    assert exc_expired.value.error_code == "TOKEN_EXPIRED"


async def test_write_tool_exception_records_failed_span_and_blocks_token_replay(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    _, _, _, approval_service, policy_engine, tool_bus, audit_repo = await _build_approval_kernel(
        session_factory
    )
    # Invalid empty service_name triggers ValueError inside restart_demo_service handler
    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": ""},
    )
    decision = await policy_engine.evaluate(intent)
    assert decision.approval_id is not None

    _, approved_intent, token_str = await approval_service.approve_and_issue_token(
        decision.approval_id,
        approver_actor_id="user:admin",
    )
    with pytest.raises(ValueError, match="service_name"):
        await tool_bus.execute(approved_intent, token_str)

    spans = await audit_repo.list_by_trace(intent.trace_id)
    assert any(span.status is AuditStatus.FAILED for span in spans)

    # Replaying the consumed write token after tool exception is rejected
    with pytest.raises(SecurityError) as exc_replay:
        await tool_bus.execute(approved_intent, token_str)
    assert exc_replay.value.error_code == "TOKEN_REPLAYED"


async def test_reject_handles_expiry_atomically_without_toctou(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    repo = PostgresApprovalRepository(session_factory)
    token_service = ExecutionTokenService(
        hmac_secret=TEST_HMAC_SECRET,
        token_repo=PostgresExecutionTokenRepository(session_factory),
    )
    service = ApprovalService(
        approval_repo=repo,
        token_service=token_service,
        audit_repo=PostgresAuditSpanRepository(session_factory),
    )
    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "edge-gw"},
    )
    soon = await service.create_pending(
        intent,
        risk_level=RiskLevel.WRITE_CONFIRM,
        expires_at=datetime.now(UTC) + timedelta(milliseconds=50),
    )
    await asyncio.sleep(0.12)

    with pytest.raises(SecurityError) as exc_info:
        await service.reject(soon.id, approver_actor_id="user:admin", reason="too late")
    assert exc_info.value.error_code == "APPROVAL_EXPIRED"

    row_after = await repo.get(soon.id)
    assert row_after is not None
    assert row_after.status is ApprovalStatus.EXPIRED

    expired_locked = await service.create_pending(
        intent,
        risk_level=RiskLevel.WRITE_LOCKED,
        expires_at=datetime.now(UTC) - timedelta(seconds=1),
    )
    with pytest.raises(SecurityError) as exc_locked_expired:
        await service.approve_locked(expired_locked.id, approver_actor_id="user:admin")
    assert exc_locked_expired.value.error_code == "APPROVAL_EXPIRED"
    locked_after = await repo.get(expired_locked.id)
    assert locked_after is not None and locked_after.status is ApprovalStatus.EXPIRED


async def test_control_plane_audit_failure_rolls_back_pending_and_token_issuance(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    plugin_host, token_service, approval_repo, ok_service, _, _, _ = await _build_approval_kernel(
        session_factory
    )

    class FailingAuditRepo(PostgresAuditSpanRepository):
        async def append(self, span: AuditSpan) -> AuditSpan:
            raise RuntimeError("simulated audit DB failure")

    failing_audit = FailingAuditRepo(session_factory)
    failing_approval_service = ApprovalService(
        approval_repo=approval_repo,
        token_service=token_service,
        audit_repo=failing_audit,
    )
    failing_policy = PolicyEngine(
        plugin_host=plugin_host,
        token_service=token_service,
        audit_repo=failing_audit,
        approval_service=failing_approval_service,
    )

    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "atomic-svc"},
    )
    with pytest.raises(RuntimeError, match="simulated audit DB failure"):
        await failing_policy.evaluate(intent)

    orphans = [
        item for item in await approval_repo.list_approvals() if item.intent_id == intent.intent_id
    ]
    assert orphans == []

    pending = await ok_service.create_pending(intent, risk_level=RiskLevel.WRITE_CONFIRM)
    with pytest.raises(RuntimeError, match="simulated audit DB failure"):
        await failing_approval_service.approve_and_issue_token(
            pending.id,
            approver_actor_id="user:admin",
        )

    after = await approval_repo.get(pending.id)
    assert after is not None
    assert after.status is ApprovalStatus.PENDING
    async with session_factory() as session:
        leaked = (
            await session.execute(
                select(ExecutionTokenRow.jti).where(ExecutionTokenRow.approval_id == pending.id)
            )
        ).scalars().all()
    assert leaked == []


async def test_approve_locked_rejects_write_confirm_and_write_confirm_enforces_window(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    _, _, approval_repo, approval_service, _, _, _ = await _build_approval_kernel(session_factory)
    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "wc-svc"},
    )
    wc_record = await approval_service.create_pending(intent, risk_level=RiskLevel.WRITE_CONFIRM)

    with pytest.raises(SecurityError) as exc_locked:
        await approval_service.approve_locked(wc_record.id, approver_actor_id="user:admin")
    assert exc_locked.value.status_code == 409
    assert exc_locked.value.error_code == "APPROVAL_REQUIRES_CONFIRM_FLOW"
    refreshed = await approval_repo.get(wc_record.id)
    assert refreshed is not None and refreshed.status is ApprovalStatus.PENDING

    future = datetime.now(UTC) + timedelta(hours=2)
    windowed_wc = await approval_service.create_pending(
        intent,
        risk_level=RiskLevel.WRITE_CONFIRM,
        window_start=future,
        window_end=future + timedelta(hours=1),
        expires_at=future + timedelta(hours=2),
    )
    with pytest.raises(SecurityError) as exc_window:
        await approval_service.approve_and_issue_token(
            windowed_wc.id,
            approver_actor_id="user:admin",
        )
    assert exc_window.value.error_code == "APPROVAL_OUTSIDE_WINDOW"


async def test_attach_risk_summary_does_not_mutate_terminal_approval(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    _, _, approval_repo, approval_service, _, _, _ = await _build_approval_kernel(session_factory)
    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "immutable-svc"},
    )
    rec = await approval_service.create_pending(
        intent,
        risk_level=RiskLevel.WRITE_CONFIRM,
        risk_summary="original summary",
    )
    await approval_service.reject(rec.id, approver_actor_id="user:admin", reason="denied")

    updated = await approval_service.attach_risk_summary(
        rec.id,
        risk_summary="tampered after reject",
    )
    assert updated is None
    persisted = await approval_repo.get(rec.id)
    assert persisted is not None
    assert persisted.risk_summary == "original summary"
