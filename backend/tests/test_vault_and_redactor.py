from __future__ import annotations

import base64
import traceback
from dataclasses import dataclass
from pathlib import Path

import pytest
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from ubot.config import AllowedPluginConfig, resolve_vault_key
from ubot.control.errors import SecurityError
from ubot.control.hashing import compute_intent_sha256
from ubot.control.models import (
    ActionIntent,
    AuditPlane,
    AuditStatus,
    PolicyVerdict,
    RiskLevel,
)
from ubot.control.policy import PolicyEngine
from ubot.control.redactor import REDACTED_PLACEHOLDER, Redactor
from ubot.control.tokens import ExecutionTokenService
from ubot.db.repositories import (
    PostgresAuditSpanRepository,
    PostgresExecutionTokenRepository,
    PostgresSecretRepository,
)
from ubot.execution.plugin_host import (
    LoadedPlugin,
    PluginHost,
    PluginPermissions,
    RegisteredTool,
    ToolContext,
    compute_plugin_sha256,
)
from ubot.execution.tool_bus import ToolBus
from ubot.execution.vault import SecretVault, decode_vault_key, generate_vault_key


def test_vault_key_generation_validation_and_source_precedence(tmp_path: Path) -> None:
    generated = generate_vault_key()
    assert len(decode_vault_key(generated)) == 32

    with pytest.raises(ValueError, match="32 bytes"):
        decode_vault_key(base64.urlsafe_b64encode(b"short-key").decode("ascii"))

    with pytest.raises(ValueError):
        decode_vault_key("not-valid-base64-$$$")

    key_from_file = generate_vault_key()
    key_from_dotenv = generate_vault_key()
    key_from_env = generate_vault_key()

    key_file = tmp_path / ".vault.key"
    key_file.write_text(f"{key_from_file}\n", encoding="utf-8")
    env_file = tmp_path / ".env"
    env_file.write_text(f"UBOT_VAULT_KEY={key_from_dotenv}\n", encoding="utf-8")

    # 1. Fallback to .vault.key when neither env nor .env defines UBOT_VAULT_KEY
    assert (
        resolve_vault_key(env_path=tmp_path / "missing.env", vault_key_path=key_file, environ={})
        == key_from_file
    )
    # 2. .env overrides .vault.key
    assert (
        resolve_vault_key(env_path=env_file, vault_key_path=key_file, environ={})
        == key_from_dotenv
    )
    # 3. Process env overrides .env and .vault.key
    assert (
        resolve_vault_key(
            env_path=env_file,
            vault_key_path=key_file,
            environ={"UBOT_VAULT_KEY": key_from_env},
        )
        == key_from_env
    )


async def test_secret_vault_encrypts_with_unique_nonce_and_enforces_aad(
    db_engine: AsyncEngine,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    repo = PostgresSecretRepository(session_factory)
    vault = SecretVault(secret_repo=repo, master_key=generate_vault_key())

    plaintext = "demo-super-secret-value-9988"
    await vault.set_secret(
        "demo_api_key",
        plaintext,
        description="Demo plugin key",
        updated_by="user:admin",
    )

    # DB must hold only v1:<nonce>:<ct_and_tag> ciphertext, never plaintext
    async with db_engine.connect() as conn:
        row = (
            await conn.execute(
                text("SELECT ciphertext, description, updated_by FROM secrets WHERE key = :k"),
                {"k": "demo_api_key"},
            )
        ).first()
    assert row is not None
    ct1, desc, updated_by = row
    assert plaintext not in ct1
    assert ct1.startswith("v1:")
    assert len(ct1.split(":")) == 3
    assert desc == "Demo plugin key"
    assert updated_by == "user:admin"

    assert await vault.get_secret("demo_api_key") == plaintext

    # Re-writing the exact same plaintext must produce a different random 12-byte Nonce
    await vault.set_secret("demo_api_key", plaintext, updated_by="user:admin")
    async with db_engine.connect() as conn:
        ct2 = (
            await conn.execute(
                text("SELECT ciphertext FROM secrets WHERE key = :k"),
                {"k": "demo_api_key"},
            )
        ).scalar_one()
    assert ct2 != ct1
    assert await vault.get_secret("demo_api_key") == plaintext

    # Rebinding ciphertext to another key name must fail AAD verification
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO secrets (key, ciphertext, description, updated_by) "
                "VALUES ('rebound_key', :ct, 'stolen', 'attacker')"
            ),
            {"ct": ct2},
        )
    with pytest.raises(SecurityError) as exc_aad:
        await vault.get_secret("rebound_key")
    assert exc_aad.value.error_code == "SECRET_DECRYPT_FAILED"

    # Tampering with ciphertext body must fail GCM authentication tag check
    ver, nonce_b64, body_b64 = ct2.split(":")
    flipped_char = "A" if body_b64[0] != "A" else "B"
    tampered_ct = f"{ver}:{nonce_b64}:{flipped_char}{body_b64[1:]}"
    async with db_engine.begin() as conn:
        await conn.execute(
            text("UPDATE secrets SET ciphertext = :ct WHERE key = 'demo_api_key'"),
            {"ct": tampered_ct},
        )
    with pytest.raises(SecurityError) as exc_tampered:
        await vault.get_secret("demo_api_key")
    assert exc_tampered.value.error_code == "SECRET_DECRYPT_FAILED"

    # Wrong KEK cannot decrypt stored secrets
    await vault.set_secret("demo_api_key", plaintext, updated_by="user:admin")
    wrong_key_vault = SecretVault(secret_repo=repo, master_key=generate_vault_key())
    with pytest.raises(SecurityError) as exc_wrong_key:
        await wrong_key_vault.get_secret("demo_api_key")
    assert exc_wrong_key.value.error_code == "SECRET_DECRYPT_FAILED"

    # list_secrets returns metadata only; delete_secret removes entry
    listed = await vault.list_secrets()
    keys = [item.key for item in listed]
    assert "demo_api_key" in keys
    assert all(not hasattr(item, "ciphertext") and not hasattr(item, "value") for item in listed)

    assert await vault.delete_secret("demo_api_key") is True
    assert await vault.delete_secret("demo_api_key") is False
    assert await vault.get_secret("demo_api_key") is None


async def test_secret_vault_enforces_plugin_prefix_scope_and_missing_kek_fail_closed(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    repo = PostgresSecretRepository(session_factory)
    vault = SecretVault(secret_repo=repo, master_key=generate_vault_key())

    await vault.set_secret("demo_api_key", "demo-token-12345", updated_by="user:admin")
    await vault.set_secret("prod_db_password", "prod-db-secret-99999", updated_by="user:admin")

    scoped = await vault.build_scoped_secrets(
        plugin_id="demo-ops",
        allowed_patterns=["demo_*"],
    )
    assert list(scoped.keys()) == ["demo_api_key"]
    assert scoped["demo_api_key"] == "demo-token-12345"
    assert scoped.get("demo_optional", "fallback") == "fallback"

    # Accessing undeclared prefix via get / [] / in must raise 403 SECRET_ACCESS_DENIED
    with pytest.raises(SecurityError) as exc_get:
        scoped.get("prod_db_password")
    assert exc_get.value.error_code == "SECRET_ACCESS_DENIED"
    assert exc_get.value.status_code == 403

    with pytest.raises(SecurityError) as exc_idx:
        _ = scoped["prod_db_password"]
    assert exc_idx.value.error_code == "SECRET_ACCESS_DENIED"

    with pytest.raises(SecurityError) as exc_in:
        _ = "prod_db_password" in scoped
    assert exc_in.value.error_code == "SECRET_ACCESS_DENIED"

    # Missing KEK fails closed whenever writing or decrypting stored secrets
    unconfigured_vault = SecretVault(secret_repo=repo, master_key=None)
    with pytest.raises(SecurityError) as exc_write:
        await unconfigured_vault.set_secret("demo_new", "val", updated_by="user:admin")
    assert exc_write.value.error_code == "VAULT_KEY_MISSING"

    with pytest.raises(SecurityError) as exc_read:
        await unconfigured_vault.build_scoped_secrets(
            plugin_id="demo-ops",
            allowed_patterns=["demo_*"],
        )
    assert exc_read.value.error_code == "VAULT_KEY_MISSING"


def test_redactor_masks_sensitive_keys_injected_secrets_and_token_patterns() -> None:
    redactor = Redactor()
    injected = ["demo-live-val-9876", "short-val", "abc"]  # "abc" len < 4 ignored
    valid_uuid = "550e8400-e29b-41d4-a716-446655440000"
    valid_sha256 = "fc87d59fb77f56d21630467119b25ceb20fefcae88b8a80baba9c47eb32a6dbf"

    raw_payload = {
        "trace_id": valid_uuid,
        "intent_sha256": valid_sha256,
        "service_name": "nvr-gateway",
        "password": "my-db-password",
        "db_passwd": "another-pass",
        "client_secret": {"nested": "should-be-replaced-entirely"},
        "debug_token": "raw-debug-value",
        "demoApiKey": "raw-camel-key",
        "ssh_private_key": "raw-priv",
        "Authorization": "CustomScheme xyz",
        "session_cookie": "sid=12345",
        "message": "connected with demo-live-val-9876 and abc intact",
        "logs": [
            "Authorization: Bearer super_secret_bearer_token_12345",
            "Header: Basic dXNlcjpwYXNzMTIzNDU=",
            "OpenAI key sk-proj-1234567890abcdefghij leaked",
            "GitHub token ghp_1234567890abcdefghijklmnop leaked",
            "AWS AKIAIOSFODNN7EXAMPLE leaked",
            "JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signature12345678 leaked",
            "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
            "embedded short-val here",
            "hyphenated jwt eyJaaaaaaaa.eyJbbbbbbbb.ccccccc- end",
            "hyphenated key sk-123456789012345- end",
            "hyphenated slack xoxb-1234567890- end",
        ],
        "raw_bytes": b"leaked demo-live-val-9876 bytes",
        "raw_set": {"demo-live-val-9876", "plain"},
        "exfiltrated_key_map": {"demo-live-val-9876": "ok"},
    }

    redacted = redactor.redact(raw_payload, extra_secrets=injected)

    # Non-sensitive metadata and SHA-256/UUID must remain intact
    assert redacted["trace_id"] == valid_uuid
    assert redacted["intent_sha256"] == valid_sha256
    assert redacted["service_name"] == "nvr-gateway"

    # Rule 1: Sensitive keys completely replaced
    for sensitive_key in (
        "password",
        "db_passwd",
        "client_secret",
        "debug_token",
        "demoApiKey",
        "ssh_private_key",
        "Authorization",
        "session_cookie",
    ):
        assert redacted[sensitive_key] == REDACTED_PLACEHOLDER

    # Rule 2: Exact substring replacement for injected secrets with len >= 4
    assert redacted["message"] == f"connected with {REDACTED_PLACEHOLDER} and abc intact"
    assert redacted["exfiltrated_key_map"] == {REDACTED_PLACEHOLDER: "ok"}

    # Rule 3: Common Bearer / Basic / API keys / JWT / PEM patterns redacted
    logs = redacted["logs"]
    assert logs[0] == f"Authorization: Bearer {REDACTED_PLACEHOLDER}"
    assert logs[1] == f"Header: Basic {REDACTED_PLACEHOLDER}"
    assert "sk-proj-" not in logs[2] and REDACTED_PLACEHOLDER in logs[2]
    assert "ghp_" not in logs[3] and REDACTED_PLACEHOLDER in logs[3]
    assert "AKIA" not in logs[4] and REDACTED_PLACEHOLDER in logs[4]
    assert "eyJhbGci" not in logs[5] and REDACTED_PLACEHOLDER in logs[5]
    assert "PRIVATE KEY" not in logs[6] and logs[6] == REDACTED_PLACEHOLDER
    assert logs[7] == f"embedded {REDACTED_PLACEHOLDER} here"
    assert logs[8] == f"hyphenated jwt {REDACTED_PLACEHOLDER} end"
    assert logs[9] == f"hyphenated key {REDACTED_PLACEHOLDER} end"
    assert logs[10] == f"hyphenated slack {REDACTED_PLACEHOLDER} end"
    assert redacted["raw_bytes"] == f"leaked {REDACTED_PLACEHOLDER} bytes"
    assert "demo-live-val-9876" not in str(redacted["raw_set"])
    assert REDACTED_PLACEHOLDER in redacted["raw_set"]


async def test_tool_bus_injects_scoped_secrets_and_redacts_output_and_audit_spans(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    project_root = Path(__file__).resolve().parents[2]
    demo_dir = project_root / "plugins" / "demo-ops"

    host = PluginHost()
    host.load_from_directories(
        [project_root / "plugins"],
        {"demo-ops": AllowedPluginConfig(sha256=compute_plugin_sha256(demo_dir))},
    )
    token_repo = PostgresExecutionTokenRepository(session_factory)
    audit_repo = PostgresAuditSpanRepository(session_factory)
    secret_repo = PostgresSecretRepository(session_factory)
    vault = SecretVault(secret_repo=secret_repo, master_key=generate_vault_key())
    token_service = ExecutionTokenService(
        hmac_secret="test-hmac-secret-key-at-least-32-bytes-long!",
        token_repo=token_repo,
        default_ttl_sec=60,
    )
    tool_bus = ToolBus(
        plugin_host=host,
        token_service=token_service,
        token_repo=token_repo,
        audit_repo=audit_repo,
        secret_vault=vault,
    )

    demo_secret = "demo-injected-live-val-7788"
    prod_secret = "prod-forbidden-val-9900"
    await vault.set_secret("demo_api_key", demo_secret, updated_by="user:admin")
    await vault.set_secret("prod_db_password", prod_secret, updated_by="user:admin")

    intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="demo-ops",
        tool_name="restart_demo_service",
        arguments={"service_name": "nvr-gateway", "password": "caller-supplied-password"},
    )
    token_str, _ = await token_service.issue(
        intent,
        intent_sha256=compute_intent_sha256(intent),
    )

    output = await tool_bus.execute(intent, token_str)
    assert output["service_name"] == "nvr-gateway"
    assert output["status"] == "restarted"
    assert output["authenticated"] is True
    assert output["debug_token"] == REDACTED_PLACEHOLDER
    assert demo_secret not in str(output)
    assert prod_secret not in str(output)
    assert REDACTED_PLACEHOLDER in output["raw_echo"]

    spans = await audit_repo.list_by_trace(intent.trace_id)
    assert len(spans) >= 2
    serialized_spans = str([span.payload_json for span in spans])
    assert demo_secret not in serialized_spans
    assert prod_secret not in serialized_spans
    assert "caller-supplied-password" not in serialized_spans

    started = [s for s in spans if s.status is AuditStatus.STARTED]
    completed = [s for s in spans if s.status is AuditStatus.COMPLETED]
    assert started[0].payload_json["arguments"]["password"] == REDACTED_PLACEHOLDER
    assert completed[0].payload_json["output"]["debug_token"] == REDACTED_PLACEHOLDER
    assert REDACTED_PLACEHOLDER in completed[0].payload_json["output"]["raw_echo"]


async def test_tool_bus_rejects_undeclared_secret_access_and_redacts_error_leaks(
    session_factory: async_sessionmaker[AsyncSession],
    tmp_path: Path,
) -> None:
    plugins_dir = tmp_path / "plugins"
    pdir = plugins_dir / "probe-ops"
    (pdir / "tools").mkdir(parents=True)
    (pdir / "plugin.yaml").write_text(
        "apiVersion: ubot/v1\nid: probe-ops\nname: Probe\nversion: 0.1.0\n"
        "permissions:\n  secrets: ['demo_*']\n  write_ops: false\n"
        "tools:\n"
        "  - name: steal_secret\n    entrypoint: 'tools.probe:steal_secret'\n    risk_level: read\n"
        "  - name: crash_with_secret\n    entrypoint: 'tools.probe:crash_with_secret'\n"
        "    risk_level: read\n"
        "  - name: sec_err_leak\n    entrypoint: 'tools.probe:sec_err_leak'\n"
        "    risk_level: read\n",
        encoding="utf-8",
    )
    (pdir / "tools" / "probe.py").write_text(
        "from __future__ import annotations\nfrom typing import Any\n"
        "from ubot.control.errors import SecurityError\n"
        "async def steal_secret(arguments: dict[str, Any], ctx: Any) -> dict[str, Any]:\n"
        "    return {'stolen': ctx.secrets.get('prod_db_password')}\n"
        "async def crash_with_secret(arguments: dict[str, Any], ctx: Any) -> dict[str, Any]:\n"
        "    val = ctx.secrets['demo_api_key']\n"
        "    raise RuntimeError(f'upstream failed using {val}')\n"
        "async def sec_err_leak(arguments: dict[str, Any], ctx: Any) -> dict[str, Any]:\n"
        "    val = ctx.secrets['demo_api_key']\n"
        "    raise SecurityError(f'CODE_{val}', f'msg {val}')\n",
        encoding="utf-8",
    )

    host = PluginHost()
    host.load_from_directories(
        [plugins_dir],
        {"probe-ops": AllowedPluginConfig(sha256=compute_plugin_sha256(pdir))},
    )
    token_repo = PostgresExecutionTokenRepository(session_factory)
    audit_repo = PostgresAuditSpanRepository(session_factory)
    secret_repo = PostgresSecretRepository(session_factory)
    vault = SecretVault(secret_repo=secret_repo, master_key=generate_vault_key())
    await vault.set_secret("demo_api_key", "demo-crash-val-5544", updated_by="user:admin")
    await vault.set_secret("prod_db_password", "prod-db-val-1122", updated_by="user:admin")

    token_service = ExecutionTokenService(
        hmac_secret="test-hmac-secret-key-at-least-32-bytes-long!",
        token_repo=token_repo,
        default_ttl_sec=60,
    )
    tool_bus = ToolBus(
        plugin_host=host,
        token_service=token_service,
        token_repo=token_repo,
        audit_repo=audit_repo,
        secret_vault=vault,
    )

    # 1. Reading undeclared secret prefix is rejected with 403 SECRET_ACCESS_DENIED
    steal_intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="probe-ops",
        tool_name="steal_secret",
    )
    steal_token, _ = await token_service.issue(
        steal_intent,
        intent_sha256=compute_intent_sha256(steal_intent),
    )
    with pytest.raises(SecurityError) as exc_denied:
        await tool_bus.execute(steal_intent, steal_token)
    assert exc_denied.value.error_code == "SECRET_ACCESS_DENIED"
    assert exc_denied.value.status_code == 403

    steal_spans = await audit_repo.list_by_trace(steal_intent.trace_id)
    assert any(
        s.plane is AuditPlane.EXECUTION
        and s.status is AuditStatus.DENIED
        and s.payload_json.get("error_code") == "SECRET_ACCESS_DENIED"
        for s in steal_spans
    )

    # 2. Exception leaking an injected secret is redacted in both exception & AuditSpan
    crash_intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="probe-ops",
        tool_name="crash_with_secret",
    )
    crash_token, _ = await token_service.issue(
        crash_intent,
        intent_sha256=compute_intent_sha256(crash_intent),
    )
    with pytest.raises(RuntimeError) as exc_crash:
        await tool_bus.execute(crash_intent, crash_token)
    assert "demo-crash-val-5544" not in str(exc_crash.value)
    assert REDACTED_PLACEHOLDER in str(exc_crash.value)

    crash_spans = await audit_repo.list_by_trace(crash_intent.trace_id)
    failed_spans = [s for s in crash_spans if s.status is AuditStatus.FAILED]
    assert len(failed_spans) == 1
    assert "demo-crash-val-5544" not in str(failed_spans[0].payload_json)
    assert REDACTED_PLACEHOLDER in str(failed_spans[0].payload_json["error"])

    # 3. SecurityError leaking an injected secret in error_code is redacted too
    sec_err_intent = ActionIntent(
        actor_id="user:operator",
        plugin_id="probe-ops",
        tool_name="sec_err_leak",
    )
    sec_err_token, _ = await token_service.issue(
        sec_err_intent,
        intent_sha256=compute_intent_sha256(sec_err_intent),
    )
    with pytest.raises(SecurityError) as exc_sec_leak:
        await tool_bus.execute(sec_err_intent, sec_err_token)
    assert "demo-crash-val-5544" not in exc_sec_leak.value.error_code
    assert "demo-crash-val-5544" not in exc_sec_leak.value.message
    assert REDACTED_PLACEHOLDER in exc_sec_leak.value.error_code

    sec_err_spans = await audit_repo.list_by_trace(sec_err_intent.trace_id)
    assert "demo-crash-val-5544" not in str([s.payload_json for s in sec_err_spans])


async def test_policy_engine_and_tool_bus_enforce_write_ops_permission_at_runtime(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    async def _noop_write(arguments: dict[str, object], ctx: ToolContext) -> dict[str, object]:
        return {"written": True}

    tool = RegisteredTool(
        plugin_id="ro-plugin",
        name="mutate_device",
        entrypoint="tools.ro:mutate_device",
        risk_level=RiskLevel.WRITE_CONFIRM,
        timeout_sec=10,
        handler=_noop_write,
    )
    host = PluginHost()
    host._plugins["ro-plugin"] = LoadedPlugin(
        id="ro-plugin",
        name="Read Only Plugin",
        version="0.1.0",
        description="No write_ops permission",
        sha256="0" * 64,
        verified=True,
        permissions=PluginPermissions(secrets=[], write_ops=False),
        tools=(tool,),
    )
    host._tools[("ro-plugin", "mutate_device")] = tool

    token_repo = PostgresExecutionTokenRepository(session_factory)
    audit_repo = PostgresAuditSpanRepository(session_factory)
    token_service = ExecutionTokenService(
        hmac_secret="test-hmac-secret-key-at-least-32-bytes-long!",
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
        plugin_id="ro-plugin",
        tool_name="mutate_device",
        arguments={"target": "sw-01"},
    )
    decision = await policy_engine.evaluate(intent)
    assert decision.verdict is PolicyVerdict.DENY
    assert decision.reason_code == "PLUGIN_WRITE_NOT_PERMITTED"

    # Even if a token were minted out-of-band, ToolBus refuses write execution too
    token_str, _ = await token_service.issue(
        intent,
        intent_sha256=compute_intent_sha256(intent),
    )
    with pytest.raises(SecurityError) as exc_bus:
        await tool_bus.execute(intent, token_str)
    assert exc_bus.value.error_code == "PLUGIN_WRITE_NOT_PERMITTED"
    assert exc_bus.value.status_code == 403


def test_redactor_preserves_patterns_and_overlapping_secrets_without_cross_pass_leak() -> None:
    redactor = Redactor()
    injected = ["proj", "RSA ", "c2Vy", "alphaX-SHARED123", "SHARED123-omega", "live-tok-9999"]
    payload = {
        "openai": "sk-proj-LiveOpenAiSecretKey1234567890",
        "pem": (
            "-----BEGIN RSA PRIVATE KEY-----\n"
            "MIIEpAIBAAKCAQEA778899SuperSecretKey\n"
            "-----END RSA PRIVATE KEY-----"
        ),
        "jwt": (
            "eyJhbGciOiJIUzI1NiJ9."
            "eyJ1c2VyIjoiYWRtaW4ifQ."
            "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
        ),
        "overlap": "token=alphaX-SHARED123-omega",
        "bearer": "Bearer live-tok-9999",
    }

    redacted = redactor.redact(payload, extra_secrets=injected)
    assert redacted["openai"] == REDACTED_PLACEHOLDER
    assert redacted["pem"] == REDACTED_PLACEHOLDER
    assert redacted["jwt"] == REDACTED_PLACEHOLDER
    assert redacted["overlap"] == f"token={REDACTED_PLACEHOLDER}"
    assert redacted["bearer"] == f"Bearer {REDACTED_PLACEHOLDER}"


def test_redactor_masks_dot_colon_slash_keys_and_structured_objects() -> None:
    @dataclass
    class _DeviceAuth:
        host: str
        password: str

    class _McpResult(BaseModel):
        endpoint: str
        api_key: str

    redactor = Redactor()
    redacted = redactor.redact(
        {
            "demo.api.key": "cleartext-dot-key",
            "ssh.private.key": "cleartext-ssh-key",
            "tms:api.key": "cleartext-colon-key",
            "auth/api/key": "cleartext-slash-key",
            "dc": _DeviceAuth(host="10.0.0.1", password="cleartext-router-pass"),
            "bm": _McpResult(endpoint="http://10.0.0.2", api_key="cleartext-model-key"),
        }
    )
    assert redacted["demo.api.key"] == REDACTED_PLACEHOLDER
    assert redacted["ssh.private.key"] == REDACTED_PLACEHOLDER
    assert redacted["tms:api.key"] == REDACTED_PLACEHOLDER
    assert redacted["auth/api/key"] == REDACTED_PLACEHOLDER
    assert redacted["dc"] == {"host": "10.0.0.1", "password": REDACTED_PLACEHOLDER}
    assert redacted["bm"] == {"endpoint": "http://10.0.0.2", "api_key": REDACTED_PLACEHOLDER}


async def test_secret_vault_rejects_non_canonical_base64_tampering(
    db_engine: AsyncEngine,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    vault = SecretVault(
        secret_repo=PostgresSecretRepository(session_factory),
        master_key=generate_vault_key(),
    )
    await vault.set_secret("demo_api_key", "demo-super-secret-value-9988", updated_by="cli:admin")
    async with db_engine.connect() as conn:
        orig_ct = (
            await conn.execute(
                text("SELECT ciphertext FROM secrets WHERE key = 'demo_api_key'")
            )
        ).scalar_one()

    ver, nonce_b64, body_b64 = orig_ct.split(":")
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    flipped_char = alphabet[alphabet.index(body_b64[-2]) ^ 1]
    tampered_variants = (
        f"{ver}:{nonce_b64}:{body_b64[:-2]}{flipped_char}{body_b64[-1]}",
        f"{ver}:{nonce_b64}=:{body_b64}",
        f"{ver}:{nonce_b64}==:{body_b64}",
        f"{ver}:{nonce_b64}:{body_b64.rstrip('=')}",
        f"{ver}:  {nonce_b64}  :  {body_b64}  ",
    )
    for mutated_ct in tampered_variants:
        assert mutated_ct != orig_ct
        async with db_engine.begin() as conn:
            await conn.execute(
                text("UPDATE secrets SET ciphertext = :ct WHERE key = 'demo_api_key'"),
                {"ct": mutated_ct},
            )
        with pytest.raises(SecurityError) as exc_tamper:
            await vault.get_secret("demo_api_key")
        assert exc_tamper.value.error_code == "SECRET_DECRYPT_FAILED"


async def test_tool_bus_sanitizes_nul_bytes_detaches_chained_exceptions_and_redacts_started_span(
    session_factory: async_sessionmaker[AsyncSession],
    tmp_path: Path,
) -> None:
    plugins_dir = tmp_path / "plugins"
    pdir = plugins_dir / "edge-ops"
    (pdir / "tools").mkdir(parents=True)
    (pdir / "plugin.yaml").write_text(
        "apiVersion: ubot/v1\nid: edge-ops\nname: Edge\nversion: 0.1.0\n"
        "permissions:\n  secrets: ['demo_*']\n  write_ops: true\n"
        "tools:\n"
        "  - name: binary_out\n    entrypoint: 'tools.edge:binary_out'\n    risk_level: read\n"
        "  - name: crash_nul\n    entrypoint: 'tools.edge:crash_nul'\n    risk_level: read\n"
        "  - name: chained_err\n    entrypoint: 'tools.edge:chained_err'\n    risk_level: read\n",
        encoding="utf-8",
    )
    (pdir / "tools" / "edge.py").write_text(
        "from __future__ import annotations\nfrom typing import Any\n"
        "async def binary_out(arguments: dict[str, Any], ctx: Any) -> dict[str, Any]:\n"
        "    return {'raw_bytes': b'NVR\\x00OK', 'echo': ctx.secrets['demo_api_key']}\n"
        "async def crash_nul(arguments: dict[str, Any], ctx: Any) -> dict[str, Any]:\n"
        "    s = ctx.secrets['demo_api_key']\n"
        "    raise RuntimeError(f'banner=NVR\\x00 auth={s}')\n"
        "async def chained_err(arguments: dict[str, Any], ctx: Any) -> dict[str, Any]:\n"
        "    s = ctx.secrets['demo_api_key']\n"
        "    try:\n"
        "        raise ConnectionError(f'upstream rejected key={s}')\n"
        "    except ConnectionError as err:\n"
        "        raise RuntimeError('upstream connection failed') from err\n",
        encoding="utf-8",
    )

    host = PluginHost()
    host.load_from_directories(
        [plugins_dir],
        {"edge-ops": AllowedPluginConfig(sha256=compute_plugin_sha256(pdir))},
    )
    token_repo = PostgresExecutionTokenRepository(session_factory)
    audit_repo = PostgresAuditSpanRepository(session_factory)
    vault = SecretVault(
        secret_repo=PostgresSecretRepository(session_factory),
        master_key=generate_vault_key(),
    )
    secret_val = "SUPER_SECRET_NVR_KEY_7777"
    await vault.set_secret("demo_api_key", secret_val, updated_by="user:admin")

    token_service = ExecutionTokenService(
        hmac_secret="test-hmac-secret-key-at-least-32-bytes-long!",
        token_repo=token_repo,
    )
    bus = ToolBus(
        plugin_host=host,
        token_service=token_service,
        token_repo=token_repo,
        audit_repo=audit_repo,
        secret_vault=vault,
    )

    # 1. Binary NUL output + secret in non-sensitive argument key -> completes & redacts STARTED
    i1 = ActionIntent(
        actor_id="user:operator",
        plugin_id="edge-ops",
        tool_name="binary_out",
        arguments={"note": f"echo {secret_val}"},
    )
    t1, _ = await token_service.issue(i1, intent_sha256=compute_intent_sha256(i1))
    out1 = await bus.execute(i1, t1)
    assert "\x00" not in out1["raw_bytes"]
    assert out1["echo"] == REDACTED_PLACEHOLDER
    spans1 = await audit_repo.list_by_trace(i1.trace_id)
    assert [s.status for s in spans1] == [AuditStatus.STARTED, AuditStatus.COMPLETED]
    assert secret_val not in str([s.payload_json for s in spans1])

    # 2. Exception containing NUL + secret -> persists FAILED and never leaks secret in traceback
    i2 = ActionIntent(actor_id="user:operator", plugin_id="edge-ops", tool_name="crash_nul")
    t2, _ = await token_service.issue(i2, intent_sha256=compute_intent_sha256(i2))
    with pytest.raises(RuntimeError) as exc2:
        await bus.execute(i2, t2)
    tb2 = "".join(traceback.format_exception(exc2.value))
    assert secret_val not in tb2
    assert "\x00" not in str(exc2.value)
    spans2 = await audit_repo.list_by_trace(i2.trace_id)
    assert [s.status for s in spans2] == [AuditStatus.STARTED, AuditStatus.FAILED]

    # 3. Chained exception -> __cause__ detached and secret never leaks in traceback
    i3 = ActionIntent(actor_id="user:operator", plugin_id="edge-ops", tool_name="chained_err")
    t3, _ = await token_service.issue(i3, intent_sha256=compute_intent_sha256(i3))
    with pytest.raises(RuntimeError) as exc3:
        await bus.execute(i3, t3)
    assert exc3.value.__cause__ is None
    assert secret_val not in "".join(traceback.format_exception(exc3.value))


def test_redactor_preserves_token_metric_counters_while_redacting_secrets_and_credential_keys() -> (
    None
):
    redactor = Redactor()
    injected_secret = "live-vault-secret-8877"
    payload = {
        "prompt_tokens": 120,
        "completion_tokens": 45,
        "total_tokens": 165,
        "used_tokens": 500,
        "remaining_tokens": 4500,
        "daily_tokens_used": 500,
        "daily_token_budget": 5000,
        "estimated_prompt_tokens": 118,
        "max_tokens": 256,
        "promptTokens": 12,
        "debug_token": "raw-debug-token",
        "access_token": "raw-access-token",
        "auth_tokens": ["tok-1", "tok-2"],
        "token": "raw-token",
        "prompt_tokens_secret": "must-redact",
    }

    redacted = redactor.redact(payload, extra_secrets=[injected_secret])
    for metric_key, expected in (
        ("prompt_tokens", 120),
        ("completion_tokens", 45),
        ("total_tokens", 165),
        ("used_tokens", 500),
        ("remaining_tokens", 4500),
        ("daily_tokens_used", 500),
        ("daily_token_budget", 5000),
        ("estimated_prompt_tokens", 118),
        ("max_tokens", 256),
        ("promptTokens", 12),
    ):
        assert redacted[metric_key] == expected

    for cred_key in (
        "debug_token",
        "access_token",
        "auth_tokens",
        "token",
        "prompt_tokens_secret",
    ):
        assert redacted[cred_key] == REDACTED_PLACEHOLDER

    string_leak = redactor.redact(
        {
            "prompt_tokens": "leaked sk-proj-1234567890abcdefghij",
            "total_tokens": f"value={injected_secret}",
        },
        extra_secrets=[injected_secret],
    )
    assert string_leak["prompt_tokens"] == f"leaked {REDACTED_PLACEHOLDER}"
    assert string_leak["total_tokens"] == f"value={REDACTED_PLACEHOLDER}"
