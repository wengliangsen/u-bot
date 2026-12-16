from __future__ import annotations

import asyncio
import shutil
from pathlib import Path

import pytest
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from tests.conftest import TEST_HMAC_SECRET
from ubot.config import AllowedPluginConfig, load_settings
from ubot.control.errors import SecurityError
from ubot.control.hashing import compute_intent_sha256
from ubot.control.models import ActionIntent, AuditPlane, AuditStatus, PolicyVerdict, RiskLevel
from ubot.control.policy import PolicyEngine
from ubot.control.tokens import ExecutionTokenService
from ubot.db.repositories import (
    PostgresAuditSpanRepository,
    PostgresExecutionTokenRepository,
)
from ubot.execution.plugin_host import (
    PluginHost,
    PluginLoadError,
    compute_plugin_sha256,
)
from ubot.execution.tool_bus import ToolBus

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEMO_PLUGIN_DIR = PROJECT_ROOT / "plugins" / "demo-ops"


def test_config_precedence_env_over_dotenv_over_yaml(tmp_path: Path) -> None:
    yaml_file = tmp_path / "core.yaml"
    yaml_file.write_text(
        "security:\n  token_ttl_sec: 45\nplugins:\n  directories:\n    - custom_plugins\n",
        encoding="utf-8",
    )
    env_file = tmp_path / ".env"
    env_file.write_text(
        "UBOT_DATABASE_URL=postgresql+psycopg://from_dotenv@localhost:5432/db1\n"
        "UBOT_HMAC_SECRET=dotenv-hmac-secret-with-32-bytes-minimum!\n"
        "UBOT_JWT_SECRET=dotenv-jwt-secret-with-32-bytes-minimum!!\n"
        "UBOT_TOKEN_TTL_SEC=90\n",
        encoding="utf-8",
    )

    from_dotenv = load_settings(
        config_path=yaml_file,
        env_path=env_file,
        environ={},
        project_root=tmp_path,
    )
    assert from_dotenv.database_url == "postgresql+psycopg://from_dotenv@localhost:5432/db1"
    assert from_dotenv.security.token_ttl_sec == 90
    assert from_dotenv.plugins.directories == ["custom_plugins"]

    from_env = load_settings(
        config_path=yaml_file,
        env_path=env_file,
        environ={
            "UBOT_DATABASE_URL": "postgresql+psycopg://from_env@localhost:5432/db2",
            "UBOT_TOKEN_TTL_SEC": "30",
        },
        project_root=tmp_path,
    )
    assert from_env.database_url == "postgresql+psycopg://from_env@localhost:5432/db2"
    assert from_env.security.token_ttl_sec == 30


def test_plugin_host_allowlist_and_sha256_verification(tmp_path: Path) -> None:
    plugins_dir = tmp_path / "plugins"
    copied = plugins_dir / "demo-ops"
    shutil.copytree(DEMO_PLUGIN_DIR, copied)

    expected_hash = compute_plugin_sha256(copied)
    host = PluginHost()
    host.load_from_directories(
        [plugins_dir],
        {"demo-ops": AllowedPluginConfig(sha256=expected_hash)},
    )
    plugin = host.get_plugin("demo-ops")
    assert plugin is not None
    assert plugin.sha256 == expected_hash
    assert plugin.verified is True
    tool = host.get_tool("demo-ops", "ping_asset")
    assert tool is not None
    assert tool.risk_level is RiskLevel.READ

    # Removing from allowlist must reject loading
    unlisted_host = PluginHost()
    with pytest.raises(PluginLoadError) as exc_unlisted:
        unlisted_host.load_from_directories([plugins_dir], {})
    assert exc_unlisted.value.error_code == "PLUGIN_NOT_ALLOWED"

    # Tampering with plugin source file must reject loading
    tool_file = copied / "tools" / "demo.py"
    tool_file.write_text(tool_file.read_text(encoding="utf-8") + "\n# tampered\n", encoding="utf-8")
    tampered_host = PluginHost()
    with pytest.raises(PluginLoadError) as exc_tampered:
        tampered_host.load_from_directories(
            [plugins_dir],
            {"demo-ops": AllowedPluginConfig(sha256=expected_hash)},
        )
    assert exc_tampered.value.error_code == "PLUGIN_HASH_MISMATCH"


def test_action_intent_rejects_self_reported_risk_level() -> None:
    with pytest.raises(ValidationError):
        ActionIntent.model_validate(
            {
                "actor_id": "user:operator",
                "plugin_id": "demo-ops",
                "tool_name": "ping_asset",
                "arguments": {"target": "10.0.0.1"},
                "risk_level": "read",
            }
        )


async def _build_kernel(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    token_ttl_sec: int = 60,
) -> tuple[
    PluginHost,
    ExecutionTokenService,
    PolicyEngine,
    ToolBus,
    PostgresAuditSpanRepository,
]:
    expected_hash = compute_plugin_sha256(DEMO_PLUGIN_DIR)
    host = PluginHost()
    host.load_from_directories(
        [PROJECT_ROOT / "plugins"],
        {"demo-ops": AllowedPluginConfig(sha256=expected_hash)},
    )
    token_repo = PostgresExecutionTokenRepository(session_factory)
    audit_repo = PostgresAuditSpanRepository(session_factory)
    token_service = ExecutionTokenService(
        hmac_secret=TEST_HMAC_SECRET,
        token_repo=token_repo,
        default_ttl_sec=token_ttl_sec,
    )
    policy_engine = PolicyEngine(
        plugin_host=host,
        token_service=token_service,
        audit_repo=audit_repo,
    )
    tool_bus = ToolBus(
        plugin_host=host,
        token_service=token_service,
        token_repo=token_repo,
        audit_repo=audit_repo,
    )
    return host, token_service, policy_engine, tool_bus, audit_repo


async def test_read_tool_policy_and_tool_bus_execute_with_audit(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    _, _, policy_engine, tool_bus, audit_repo = await _build_kernel(session_factory)
    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="ping_asset",
        arguments={"target": "10.0.0.1"},
    )

    decision = await policy_engine.evaluate(intent)
    assert decision.verdict is PolicyVerdict.ALLOW
    assert decision.risk_level is RiskLevel.READ
    assert decision.execution_token is not None
    assert decision.intent_sha256 == compute_intent_sha256(intent)

    output = await tool_bus.execute(intent, decision.execution_token)
    assert output == {"target": "10.0.0.1", "reachable": True, "latency_ms": 2.4}

    spans = await audit_repo.list_by_trace(intent.trace_id)
    assert any(
        span.plane is AuditPlane.CONTROL and span.status is AuditStatus.COMPLETED
        for span in spans
    )
    assert any(
        span.plane is AuditPlane.EXECUTION and span.status is AuditStatus.COMPLETED
        for span in spans
    )


async def test_tool_bus_rejects_tampered_arguments(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    _, _, policy_engine, tool_bus, _ = await _build_kernel(session_factory)
    original_intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="ping_asset",
        arguments={"target": "10.0.0.1"},
    )
    decision = await policy_engine.evaluate(original_intent)
    assert decision.execution_token is not None

    tampered_intent = original_intent.model_copy(update={"arguments": {"target": "10.0.0.99"}})
    with pytest.raises(SecurityError) as exc:
        await tool_bus.execute(tampered_intent, decision.execution_token)
    assert exc.value.error_code == "TOKEN_TAMPERED"


async def test_tool_bus_rejects_forged_and_non_ascii_tokens(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    _, _, policy_engine, tool_bus, _ = await _build_kernel(session_factory)
    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="ping_asset",
        arguments={"target": "10.0.0.1"},
    )
    decision = await policy_engine.evaluate(intent)
    assert decision.execution_token is not None
    payload_part, sig_part = decision.execution_token.split(".")
    forged_sig = ("A" if sig_part[0] != "A" else "B") + sig_part[1:]

    for bad_token in (
        f"{payload_part}.{forged_sig}",
        "not-a-valid-token",
        "非法中文载荷.签名",
    ):
        with pytest.raises(SecurityError) as exc:
            await tool_bus.execute(intent, bad_token)
        assert exc.value.error_code == "TOKEN_INVALID"


async def test_tool_bus_rejects_expired_token(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    _, token_service, _, tool_bus, _ = await _build_kernel(session_factory)
    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="ping_asset",
        arguments={"target": "10.0.0.1"},
    )
    expired_token, _ = await token_service.issue(
        intent,
        intent_sha256=compute_intent_sha256(intent),
        ttl_sec=-5,
    )
    with pytest.raises(SecurityError) as exc:
        await tool_bus.execute(intent, expired_token)
    assert exc.value.error_code == "TOKEN_EXPIRED"


async def test_tool_bus_prevents_replay_and_concurrent_double_spend(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    _, _, policy_engine, tool_bus, _ = await _build_kernel(session_factory)
    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="ping_asset",
        arguments={"target": "10.0.0.2"},
    )
    decision = await policy_engine.evaluate(intent)
    assert decision.execution_token is not None

    results = await asyncio.gather(
        *(tool_bus.execute(intent, decision.execution_token) for _ in range(5)),
        return_exceptions=True,
    )
    successes = [r for r in results if isinstance(r, dict)]
    replays = [
        r for r in results if isinstance(r, SecurityError) and r.error_code == "TOKEN_REPLAYED"
    ]
    assert len(successes) == 1
    assert len(replays) == 4


async def test_tool_bus_does_not_refund_token_when_tool_raises(
    session_factory: async_sessionmaker[AsyncSession],
    tmp_path: Path,
) -> None:
    plugins_dir = tmp_path / "plugins"
    plugin_dir = plugins_dir / "flaky-ops"
    (plugin_dir / "tools").mkdir(parents=True)
    (plugin_dir / "plugin.yaml").write_text(
        "apiVersion: ubot/v1\n"
        "id: flaky-ops\n"
        "name: Flaky Ops\n"
        "version: 0.1.0\n"
        "tools:\n"
        "  - name: fail_probe\n"
        '    entrypoint: "tools.flaky:fail_probe"\n'
        "    risk_level: read\n",
        encoding="utf-8",
    )
    (plugin_dir / "tools" / "flaky.py").write_text(
        "from __future__ import annotations\n"
        "from typing import Any\n"
        "async def fail_probe(arguments: dict[str, Any], ctx: Any) -> dict[str, Any]:\n"
        '    raise RuntimeError("simulated probe failure")\n',
        encoding="utf-8",
    )

    plugin_hash = compute_plugin_sha256(plugin_dir)
    host = PluginHost()
    host.load_from_directories(
        [plugins_dir],
        {"flaky-ops": AllowedPluginConfig(sha256=plugin_hash)},
    )
    token_repo = PostgresExecutionTokenRepository(session_factory)
    audit_repo = PostgresAuditSpanRepository(session_factory)
    token_service = ExecutionTokenService(
        hmac_secret=TEST_HMAC_SECRET,
        token_repo=token_repo,
        default_ttl_sec=60,
    )
    policy_engine = PolicyEngine(
        plugin_host=host,
        token_service=token_service,
        audit_repo=audit_repo,
    )
    tool_bus = ToolBus(
        plugin_host=host,
        token_service=token_service,
        token_repo=token_repo,
        audit_repo=audit_repo,
    )

    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="flaky-ops",
        tool_name="fail_probe",
        arguments={"target": "10.0.0.3"},
    )
    decision = await policy_engine.evaluate(intent)
    assert decision.execution_token is not None

    with pytest.raises(RuntimeError, match="simulated probe failure"):
        await tool_bus.execute(intent, decision.execution_token)

    with pytest.raises(SecurityError) as exc_replay:
        await tool_bus.execute(intent, decision.execution_token)
    assert exc_replay.value.error_code == "TOKEN_REPLAYED"
