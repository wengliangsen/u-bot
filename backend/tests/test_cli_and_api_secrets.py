from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine
from typer.testing import CliRunner

from tests.conftest import TEST_DATABASE_URL, TEST_HMAC_SECRET, TEST_JWT_SECRET
from ubot.api.auth import hash_password
from ubot.cli import app as cli_app
from ubot.config import AllowedPluginConfig, PluginsSettings, SecuritySettings, Settings
from ubot.control.models import ActorRole, AuditPlane
from ubot.control.redactor import REDACTED_PLACEHOLDER
from ubot.db.engine import create_session_factory
from ubot.db.repositories import (
    PostgresAuditSpanRepository,
    PostgresSecretRepository,
    PostgresUserRepository,
)
from ubot.execution.plugin_host import compute_plugin_sha256
from ubot.execution.vault import SecretVault, generate_vault_key
from ubot.main import create_app

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEMO_PLUGIN_DIR = PROJECT_ROOT / "plugins" / "demo-ops"


def test_ubot_secret_cli_set_list_delete_never_echoes_plaintext(
    db_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    vault_key = generate_vault_key()
    empty_env = tmp_path / "empty.env"
    empty_env.write_text("", encoding="utf-8")
    missing_key_file = tmp_path / "missing.vault.key"

    monkeypatch.setenv("UBOT_DATABASE_URL", TEST_DATABASE_URL)
    monkeypatch.setenv("UBOT_VAULT_KEY", vault_key)
    monkeypatch.setenv("UBOT_ENV_FILE", str(empty_env))
    monkeypatch.setenv("UBOT_VAULT_KEY_FILE", str(missing_key_file))

    runner = CliRunner()
    secret_val = "cli-super-secret-value-4242"

    # 1. Set secret via CLI --value -> stdout must never echo plaintext or ciphertext
    set_res = runner.invoke(
        cli_app,
        [
            "secret",
            "set",
            "demo_api_key",
            "--value",
            secret_val,
            "--description",
            "Demo ops credential",
        ],
    )
    assert set_res.exit_code == 0, set_res.output
    assert "demo_api_key" in set_res.output
    assert secret_val not in set_res.output
    assert "v1:" not in set_res.output

    # 2. List secrets -> shows key metadata only, never plaintext or ciphertext
    list_res = runner.invoke(cli_app, ["secret", "list"])
    assert list_res.exit_code == 0, list_res.output
    assert "demo_api_key" in list_res.output
    assert "Demo ops credential" in list_res.output
    assert secret_val not in list_res.output
    assert "v1:" not in list_res.output

    # 3. Interactive hidden prompt works cleanly when --value is omitted
    prompt_val = "cli-prompt-secret-8899"
    prompt_res = runner.invoke(
        cli_app,
        ["secret", "set", "demo_prompt_key"],
        input=f"{prompt_val}\n{prompt_val}\n",
    )
    assert prompt_res.exit_code == 0, prompt_res.output
    assert "demo_prompt_key" in prompt_res.output
    assert prompt_val not in prompt_res.output

    # 4. Invalid key name with wildcard rejected
    bad_key_res = runner.invoke(
        cli_app,
        ["secret", "set", "demo_*", "--value", "nope"],
    )
    assert bad_key_res.exit_code != 0

    # 5. Delete secret succeeds once, second delete exits non-zero
    del_res = runner.invoke(cli_app, ["secret", "delete", "demo_api_key"])
    assert del_res.exit_code == 0, del_res.output
    assert "demo_api_key" in del_res.output

    del_again = runner.invoke(cli_app, ["secret", "delete", "demo_api_key"])
    assert del_again.exit_code != 0

    # 6. Missing KEK fails cleanly with non-zero exit
    monkeypatch.delenv("UBOT_VAULT_KEY", raising=False)
    no_kek_res = runner.invoke(
        cli_app,
        ["secret", "set", "demo_no_kek", "--value", "abc12345"],
    )
    assert no_kek_res.exit_code != 0
    assert "VAULT_KEY_MISSING" in no_kek_res.output


@pytest.fixture
async def vaulted_api_client(
    db_engine: AsyncEngine,
) -> AsyncIterator[tuple[httpx.AsyncClient, str]]:
    vault_key = generate_vault_key()
    demo_hash = compute_plugin_sha256(DEMO_PLUGIN_DIR)
    settings = Settings(
        database_url=TEST_DATABASE_URL,
        hmac_secret=TEST_HMAC_SECRET,
        jwt_secret=TEST_JWT_SECRET,
        vault_key=vault_key,
        admin_password="admin-pass-123",
        security=SecuritySettings(
            token_ttl_sec=60,
            approval_ttl_sec=1800,
            allowed_plugins={"demo-ops": AllowedPluginConfig(sha256=demo_hash)},
        ),
        plugins=PluginsSettings(directories=["plugins"]),
        project_root=PROJECT_ROOT,
    )
    app = create_app(settings)
    async with app.router.lifespan_context(app):
        session_factory = create_session_factory(db_engine)
        user_repo = PostgresUserRepository(session_factory)
        await user_repo.ensure_user(
            username="operator",
            password_hash=hash_password("operator-pass-123"),
            role=ActorRole.OPERATOR,
        )
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            yield client, vault_key


async def test_api_write_approval_redacts_response_and_all_audit_spans(
    vaulted_api_client: tuple[httpx.AsyncClient, str],
    db_engine: AsyncEngine,
) -> None:
    client, vault_key = vaulted_api_client
    session_factory = create_session_factory(db_engine)
    vault = SecretVault(
        secret_repo=PostgresSecretRepository(session_factory),
        master_key=vault_key,
    )

    demo_secret = "demo-e2e-live-val-31415"
    prod_secret = "prod-e2e-forbidden-99999"
    await vault.set_secret("demo_api_key", demo_secret, updated_by="user:admin")
    await vault.set_secret("prod_db_password", prod_secret, updated_by="user:admin")

    # Verify DB stores ciphertext only
    async with db_engine.connect() as conn:
        raw_ct = (
            await conn.execute(
                text("SELECT ciphertext FROM secrets WHERE key = 'demo_api_key'")
            )
        ).scalar_one()
    assert raw_ct.startswith("v1:")
    assert demo_secret not in raw_ct

    op_login = await client.post(
        "/api/v1/auth/login",
        json={"username": "operator", "password": "operator-pass-123"},
    )
    assert op_login.status_code == 200
    op_headers = {"Authorization": f"Bearer {op_login.json()['access_token']}"}

    admin_login = await client.post(
        "/api/v1/auth/login",
        json={"username": "admin", "password": "admin-pass-123"},
    )
    assert admin_login.status_code == 200
    admin_headers = {"Authorization": f"Bearer {admin_login.json()['access_token']}"}

    # Operator submits write intent (even with a sensitive argument field)
    submit_resp = await client.post(
        "/api/v1/intents/execute",
        headers=op_headers,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "restart_demo_service",
            "arguments": {"service_name": "nvr-gateway", "password": "submit-arg-secret"},
        },
    )
    assert submit_resp.status_code == 202, submit_resp.text
    assert "submit-arg-secret" not in submit_resp.text
    approval_id = submit_resp.json()["approval_id"]
    trace_id = submit_resp.json()["trace_id"]

    # Pending approvals list must also redact sensitive args & risk_summary
    approvals_resp = await client.get("/api/v1/approvals?status=PENDING", headers=op_headers)
    assert approvals_resp.status_code == 200, approvals_resp.text
    assert "submit-arg-secret" not in approvals_resp.text
    assert approvals_resp.json()["approvals"][0]["arguments"]["password"] == REDACTED_PLACEHOLDER

    # Admin approves -> ToolBus injects demo_api_key and Redactor masks response + audit_spans
    approve_resp = await client.post(
        f"/api/v1/approvals/{approval_id}/approve",
        headers=admin_headers,
    )
    assert approve_resp.status_code == 200, approve_resp.text
    assert demo_secret not in approve_resp.text
    assert prod_secret not in approve_resp.text

    body = approve_resp.json()
    assert body["output"]["authenticated"] is True
    assert body["output"]["debug_token"] == REDACTED_PLACEHOLDER
    assert body["output"]["raw_echo"] == f"authenticated with {REDACTED_PLACEHOLDER}"

    # Verify all persisted audit_spans across all three planes have zero plaintext leaks
    audit_repo = PostgresAuditSpanRepository(session_factory)
    spans = await audit_repo.list_by_trace(trace_id)
    assert {s.plane for s in spans} == {
        AuditPlane.DECISION,
        AuditPlane.CONTROL,
        AuditPlane.EXECUTION,
    }
    serialized = str([s.payload_json for s in spans])
    assert demo_secret not in serialized
    assert prod_secret not in serialized
    assert "submit-arg-secret" not in serialized

    decision_spans = [s for s in spans if s.plane is AuditPlane.DECISION]
    assert decision_spans[0].payload_json["arguments"]["password"] == REDACTED_PLACEHOLDER


async def test_api_redacts_approval_reject_reason_and_audit_span_tool_name(
    vaulted_api_client: tuple[httpx.AsyncClient, str],
    db_engine: AsyncEngine,
) -> None:
    client, _ = vaulted_api_client
    session_factory = create_session_factory(db_engine)
    await PostgresUserRepository(session_factory).ensure_user(
        username="viewer",
        password_hash=hash_password("viewer-pass-123"),
        role=ActorRole.VIEWER,
    )

    op_tok = (
        await client.post(
            "/api/v1/auth/login",
            json={"username": "operator", "password": "operator-pass-123"},
        )
    ).json()["access_token"]
    admin_tok = (
        await client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "admin-pass-123"},
        )
    ).json()["access_token"]
    viewer_tok = (
        await client.post(
            "/api/v1/auth/login",
            json={"username": "viewer", "password": "viewer-pass-123"},
        )
    ).json()["access_token"]

    op_h = {"Authorization": f"Bearer {op_tok}"}
    admin_h = {"Authorization": f"Bearer {admin_tok}"}
    viewer_h = {"Authorization": f"Bearer {viewer_tok}"}

    sub = await client.post(
        "/api/v1/intents/execute",
        headers=op_h,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "restart_demo_service",
            "arguments": {"service_name": "nvr-2"},
        },
    )
    assert sub.status_code == 202
    ap_id = sub.json()["approval_id"]

    raw_reason = "Rejected: saw Bearer secret_bearer_999 and sk-proj-1234567890abcdefghij"
    rej = await client.post(
        f"/api/v1/approvals/{ap_id}/reject",
        headers=admin_h,
        json={"reason": raw_reason},
    )
    assert rej.status_code == 200
    expected_reason = f"Rejected: saw Bearer {REDACTED_PLACEHOLDER} and {REDACTED_PLACEHOLDER}"
    assert rej.json()["approval"]["reject_reason"] == expected_reason

    listed = await client.get("/api/v1/approvals?status=REJECTED", headers=viewer_h)
    assert listed.status_code == 200
    assert listed.json()["approvals"][0]["reject_reason"] == expected_reason

    async with db_engine.connect() as conn:
        db_reason = (
            await conn.execute(
                text("SELECT reject_reason FROM approvals WHERE id = :id"),
                {"id": ap_id},
            )
        ).scalar_one()
    assert db_reason == expected_reason

    # Credential accidentally submitted in tool_name must be redacted in audit_spans.tool_name
    bad_tool = await client.post(
        "/api/v1/intents/execute",
        headers=op_h,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "sk-proj-1234567890abcdefghij",
            "arguments": {},
        },
    )
    assert bad_tool.status_code == 403
    async with db_engine.connect() as conn:
        leaked_rows = (
            await conn.execute(
                text("SELECT tool_name FROM audit_spans WHERE tool_name LIKE 'sk-proj-%'")
            )
        ).all()
    assert leaked_rows == []

