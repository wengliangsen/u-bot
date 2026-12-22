from __future__ import annotations

import json
import shutil
from collections.abc import AsyncIterator
from pathlib import Path

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncEngine
from typer.testing import CliRunner

from tests.conftest import TEST_DATABASE_URL, TEST_HMAC_SECRET, TEST_JWT_SECRET
from ubot.api.auth import hash_password
from ubot.cli import app as cli_app
from ubot.config import AllowedPluginConfig, PluginsSettings, SecuritySettings, Settings
from ubot.control.models import ActorRole
from ubot.control.redactor import REDACTED_PLACEHOLDER
from ubot.db.engine import create_session_factory
from ubot.db.repositories import PostgresSecretRepository, PostgresUserRepository
from ubot.execution.plugin_host import compute_plugin_sha256
from ubot.execution.vault import SecretVault, generate_vault_key
from ubot.main import create_app

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEMO_PLUGIN_DIR = PROJECT_ROOT / "plugins" / "demo-ops"


@pytest.fixture
async def audit_api_client(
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
        await user_repo.ensure_user(
            username="viewer",
            password_hash=hash_password("viewer-pass-123"),
            role=ActorRole.VIEWER,
        )
        secret_val = "audit-replay-super-secret-9001"
        vault = SecretVault(
            secret_repo=PostgresSecretRepository(session_factory),
            master_key=vault_key,
        )
        await vault.set_secret("demo_api_key", secret_val, updated_by="user:admin")

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            yield client, secret_val


async def _login(client: httpx.AsyncClient, username: str, password: str) -> dict[str, str]:
    resp = await client.post(
        "/api/v1/auth/login",
        json={"username": username, "password": password},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def test_audit_traces_api_pagination_filters_and_three_plane_redacted_replay(
    audit_api_client: tuple[httpx.AsyncClient, str],
) -> None:
    client, raw_secret = audit_api_client

    # Unauthenticated access is rejected with 401
    unauth = await client.get("/api/v1/audit/traces")
    assert unauth.status_code == 401

    viewer_auth = await _login(client, "viewer", "viewer-pass-123")
    op_auth = await _login(client, "operator", "operator-pass-123")
    admin_auth = await _login(client, "admin", "admin-pass-123")
    viewer_headers = {"Authorization": f"Bearer {viewer_auth['access_token']}"}
    op_headers = {"Authorization": f"Bearer {op_auth['access_token']}"}
    admin_headers = {"Authorization": f"Bearer {admin_auth['access_token']}"}

    # 1. Skill on-demand load trace
    skill_resp = await client.get("/api/v1/skills/demo-ops-guide", headers=viewer_headers)
    assert skill_resp.status_code == 200, skill_resp.text
    skill_trace_id = skill_resp.json()["trace_id"]

    # 2. Write tool -> Approval -> Admin approve -> Execution with SecretVault redaction
    write_resp = await client.post(
        "/api/v1/intents/execute",
        headers=op_headers,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "restart_demo_service",
            "arguments": {"service_name": "nvr-gateway"},
        },
    )
    assert write_resp.status_code == 202, write_resp.text
    write_body = write_resp.json()
    write_trace_id = write_body["trace_id"]
    approval_id = write_body["approval_id"]

    approve_resp = await client.post(
        f"/api/v1/approvals/{approval_id}/approve",
        headers=admin_headers,
    )
    assert approve_resp.status_code == 200, approve_resp.text

    # 3. KillSwitch toggle trace (enable then disable)
    ks_on = await client.put(
        "/api/v1/system/kill-switch",
        headers=admin_headers,
        json={"active": True, "reason": "Drill emergency stop"},
    )
    assert ks_on.status_code == 200, ks_on.text
    ks_off = await client.put(
        "/api/v1/system/kill-switch",
        headers=admin_headers,
        json={"active": False, "reason": "Drill complete"},
    )
    assert ks_off.status_code == 200, ks_off.text

    # 4. Read-only tool trace
    read_resp = await client.post(
        "/api/v1/intents/execute",
        headers=op_headers,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "ping_asset",
            "arguments": {"target": "10.0.0.1"},
        },
    )
    assert read_resp.status_code == 200, read_resp.text
    read_trace_id = read_resp.json()["trace_id"]

    # Viewer lists paginated traces (page 1 & page 2, newest first, non-overlapping)
    page1 = await client.get("/api/v1/audit/traces?page=1&page_size=2", headers=viewer_headers)
    assert page1.status_code == 200, page1.text
    p1 = page1.json()
    assert p1["page"] == 1
    assert p1["page_size"] == 2
    assert p1["total"] >= 5
    assert p1["has_next"] is True
    assert len(p1["traces"]) == 2
    assert p1["traces"][0]["trace_id"] == read_trace_id

    page2 = await client.get("/api/v1/audit/traces?page=2&page_size=2", headers=viewer_headers)
    assert page2.status_code == 200, page2.text
    p2 = page2.json()
    ids_p1 = {t["trace_id"] for t in p1["traces"]}
    ids_p2 = {t["trace_id"] for t in p2["traces"]}
    assert ids_p1.isdisjoint(ids_p2)

    # Filter by plane=execution excludes pure-control/decision traces like skill load
    exec_only = await client.get(
        "/api/v1/audit/traces?page=1&page_size=20&plane=execution",
        headers=viewer_headers,
    )
    assert exec_only.status_code == 200, exec_only.text
    exec_trace_ids = {t["trace_id"] for t in exec_only.json()["traces"]}
    assert write_trace_id in exec_trace_ids
    assert read_trace_id in exec_trace_ids
    assert skill_trace_id not in exec_trace_ids

    # Replay write_trace_id: chronological three-plane timeline, redacted, approval + jti visible
    replay = await client.get(
        f"/api/v1/audit/traces/{write_trace_id}",
        headers=viewer_headers,
    )
    assert replay.status_code == 200, replay.text
    replay_body = replay.json()
    assert replay_body["trace_id"] == write_trace_id
    assert replay_body["planes"] == ["decision", "control", "execution"]
    spans = replay_body["spans"]
    assert len(spans) >= 5
    actions = [s["action"] for s in spans]
    assert actions[0] == "intent.submit"
    assert "policy.evaluate" in actions
    assert "approval.approve" in actions
    assert actions.index("policy.evaluate") < actions.index("approval.approve")
    assert actions.index("approval.approve") < actions.index("tool.execute")

    approve_span = next(s for s in spans if s["action"] == "approval.approve")
    assert approve_span["actor_id"] == "user:admin"
    assert approve_span["payload_json"]["requested_by"] == "user:operator"
    assert approve_span["payload_json"]["jti"]

    exec_spans = [s for s in spans if s["action"] == "tool.execute"]
    assert [s["status"] for s in exec_spans] == ["STARTED", "COMPLETED"]
    assert exec_spans[1]["parent_span_id"] == exec_spans[0]["id"]
    assert exec_spans[1]["payload_json"]["output"]["debug_token"] == REDACTED_PLACEHOLDER
    assert raw_secret not in json.dumps(replay_body)

    # Replay skill_trace_id: shows skill_id
    skill_replay = await client.get(
        f"/api/v1/audit/traces/{skill_trace_id}",
        headers=viewer_headers,
    )
    assert skill_replay.status_code == 200, skill_replay.text
    assert skill_replay.json()["spans"][0]["skill_id"] == "demo-ops-guide"

    # Unknown trace_id returns 404
    missing = await client.get("/api/v1/audit/traces/no-such-trace-id", headers=viewer_headers)
    assert missing.status_code == 404
    assert missing.json()["error_code"] == "AUDIT_TRACE_NOT_FOUND"

    # NUL byte in actor_id query returns 422 VALIDATION_ERROR (never 500)
    bad_actor = await client.get(
        "/api/v1/audit/traces?actor_id=user%00bad",
        headers=viewer_headers,
    )
    assert bad_actor.status_code == 422
    assert bad_actor.json()["error_code"] == "VALIDATION_ERROR"


def _write_doctor_fixture_config(
    tmp_path: Path,
    *,
    plugins_dir: Path,
    allowed_plugins: dict[str, str],
) -> tuple[Path, Path]:
    allowed_lines = "\n".join(
        f'    {pid}:\n      sha256: "{sha}"' for pid, sha in allowed_plugins.items()
    )
    cfg = tmp_path / "core.yaml"
    cfg.write_text(
        "security:\n"
        "  token_ttl_sec: 60\n"
        "  approval_ttl_sec: 1800\n"
        "  allowed_plugins:\n"
        f"{allowed_lines}\n"
        "plugins:\n"
        f'  directories:\n    - "{plugins_dir.as_posix()}"\n'
        "skills:\n"
        '  directories:\n    - "skills"\n    - "plugins"\n'
        "  enable_user_home_skills: false\n"
        "model_router:\n"
        '  default_provider: "mock"\n'
        "  daily_token_budget: 500000\n",
        encoding="utf-8",
    )
    empty_env = tmp_path / "empty.env"
    empty_env.write_text("", encoding="utf-8")
    return cfg, empty_env


def test_ubot_doctor_and_plugin_cli_pass_and_detect_all_failure_modes(
    db_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    plugins_root = tmp_path / "plugins"
    demo_copy = plugins_root / "demo-ops"
    shutil.copytree(DEMO_PLUGIN_DIR, demo_copy)
    demo_hash = compute_plugin_sha256(demo_copy)
    cfg_file, empty_env = _write_doctor_fixture_config(
        tmp_path,
        plugins_dir=plugins_root,
        allowed_plugins={"demo-ops": demo_hash},
    )
    vault_key = generate_vault_key()
    missing_key_file = tmp_path / "missing.vault.key"

    monkeypatch.setenv("UBOT_CONFIG_FILE", str(cfg_file))
    monkeypatch.setenv("UBOT_ENV_FILE", str(empty_env))
    monkeypatch.setenv("UBOT_PROJECT_ROOT", str(PROJECT_ROOT))
    monkeypatch.setenv("UBOT_DATABASE_URL", TEST_DATABASE_URL)
    monkeypatch.setenv("UBOT_HMAC_SECRET", TEST_HMAC_SECRET)
    monkeypatch.setenv("UBOT_JWT_SECRET", TEST_JWT_SECRET)
    monkeypatch.setenv("UBOT_VAULT_KEY", vault_key)
    monkeypatch.setenv("UBOT_VAULT_KEY_FILE", str(missing_key_file))

    runner = CliRunner()

    # 1. Healthy environment -> exit 0, all 4 checks pass, secrets never echoed
    ok_res = runner.invoke(cli_app, ["doctor"])
    assert ok_res.exit_code == 0, ok_res.output
    for check_name in ("config", "database", "vault_key", "plugins"):
        assert check_name in ok_res.output
    assert "[PASS]" in ok_res.output
    assert TEST_HMAC_SECRET not in ok_res.output
    assert TEST_JWT_SECRET not in ok_res.output
    assert vault_key not in ok_res.output

    # JSON output mode works cleanly
    json_res = runner.invoke(cli_app, ["doctor", "--json"])
    assert json_res.exit_code == 0, json_res.output
    report = json.loads(json_res.output)
    assert report["ok"] is True
    assert {c["name"] for c in report["checks"]} == {"config", "database", "vault_key", "plugins"}

    # ubot plugin list works cleanly
    plugin_res = runner.invoke(cli_app, ["plugin", "list"])
    assert plugin_res.exit_code == 0, plugin_res.output
    assert "demo-ops" in plugin_res.output
    assert "ping_asset" in plugin_res.output
    assert "restart_demo_service" in plugin_res.output

    # 2. Invalid config (short HMAC secret) -> non-zero exit + config FAIL, raw secret NEVER echoed
    short_hmac = "short-hmac-secret-never-echo"
    monkeypatch.setenv("UBOT_HMAC_SECRET", short_hmac)
    bad_cfg = runner.invoke(cli_app, ["doctor", "--json"])
    assert bad_cfg.exit_code != 0
    assert short_hmac not in bad_cfg.output
    bad_cfg_report = json.loads(bad_cfg.output)
    checks_by_name = {c["name"]: c for c in bad_cfg_report["checks"]}
    assert checks_by_name["config"]["ok"] is False
    assert checks_by_name["database"]["ok"] is True
    assert checks_by_name["plugins"]["ok"] is True
    monkeypatch.setenv("UBOT_HMAC_SECRET", TEST_HMAC_SECRET)

    # 2b. Missing config file -> non-zero exit + config FAIL
    monkeypatch.setenv("UBOT_CONFIG_FILE", str(tmp_path / "does-not-exist.yaml"))
    missing_cfg = runner.invoke(cli_app, ["doctor", "--json"])
    assert missing_cfg.exit_code != 0
    missing_cfg_checks = {c["name"]: c for c in json.loads(missing_cfg.output)["checks"]}
    assert missing_cfg_checks["config"]["ok"] is False
    monkeypatch.setenv("UBOT_CONFIG_FILE", str(cfg_file))

    # 3. Missing vault KEK -> non-zero exit + vault_key FAIL
    monkeypatch.delenv("UBOT_VAULT_KEY", raising=False)
    no_kek = runner.invoke(cli_app, ["doctor", "--json"])
    assert no_kek.exit_code != 0
    no_kek_checks = {c["name"]: c for c in json.loads(no_kek.output)["checks"]}
    assert no_kek_checks["vault_key"]["ok"] is False
    monkeypatch.setenv("UBOT_VAULT_KEY", "not-valid-base64-key-secret!")
    bad_kek = runner.invoke(cli_app, ["doctor", "--json"])
    assert bad_kek.exit_code != 0
    assert "not-valid-base64-key-secret!" not in bad_kek.output
    monkeypatch.setenv("UBOT_VAULT_KEY", vault_key)

    # 4. Unreachable & malformed DB URLs -> non-zero exit + database FAIL + password redacted
    db_secret_pw = "super-db-pw-8899"
    monkeypatch.setenv(
        "UBOT_DATABASE_URL",
        f"postgresql+psycopg://ubot:{db_secret_pw}@127.0.0.1:1/nonexistent_db",
    )
    bad_db = runner.invoke(cli_app, ["doctor", "--json"])
    assert bad_db.exit_code != 0
    assert db_secret_pw not in bad_db.output
    bad_db_checks = {c["name"]: c for c in json.loads(bad_db.output)["checks"]}
    assert bad_db_checks["database"]["ok"] is False

    monkeypatch.setenv("UBOT_DATABASE_URL", f"not-a-valid-dialect://u:{db_secret_pw}@host/db")
    malformed_db = runner.invoke(cli_app, ["doctor", "--json"])
    assert malformed_db.exit_code != 0
    assert db_secret_pw not in malformed_db.output
    malformed_checks = {c["name"]: c for c in json.loads(malformed_db.output)["checks"]}
    assert malformed_checks["database"]["ok"] is False
    assert malformed_checks["vault_key"]["ok"] is True
    monkeypatch.setenv("UBOT_DATABASE_URL", TEST_DATABASE_URL)

    # 5. Tampered plugin file -> non-zero exit + plugins FAIL with PLUGIN_HASH_MISMATCH
    demo_py = demo_copy / "tools" / "demo.py"
    demo_py.write_text(demo_py.read_text(encoding="utf-8") + "\n# tampered\n", encoding="utf-8")
    tampered = runner.invoke(cli_app, ["doctor", "--json"])
    assert tampered.exit_code != 0
    tampered_checks = {c["name"]: c for c in json.loads(tampered.output)["checks"]}
    assert tampered_checks["plugins"]["ok"] is False
    assert "PLUGIN_HASH_MISMATCH" in (tampered_checks["plugins"]["detail"] or "")


def _setup_doctor_boundary_env(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    *,
    allowed_plugins: dict[str, str] | None = None,
) -> tuple[Path, Path, Path, str]:
    plugins_root = tmp_path / "plugins"
    demo_copy = plugins_root / "demo-ops"
    shutil.copytree(DEMO_PLUGIN_DIR, demo_copy)
    demo_hash = compute_plugin_sha256(demo_copy)
    cfg_file, empty_env = _write_doctor_fixture_config(
        tmp_path,
        plugins_dir=plugins_root,
        allowed_plugins=allowed_plugins if allowed_plugins is not None else {"demo-ops": demo_hash},
    )
    vault_key = generate_vault_key()
    missing_key_file = tmp_path / "missing.vault.key"

    monkeypatch.setenv("UBOT_CONFIG_FILE", str(cfg_file))
    monkeypatch.setenv("UBOT_ENV_FILE", str(empty_env))
    monkeypatch.setenv("UBOT_PROJECT_ROOT", str(PROJECT_ROOT))
    monkeypatch.setenv("UBOT_DATABASE_URL", "invalid-no-scheme")
    monkeypatch.setenv("UBOT_HMAC_SECRET", TEST_HMAC_SECRET)
    monkeypatch.setenv("UBOT_JWT_SECRET", TEST_JWT_SECRET)
    monkeypatch.setenv("UBOT_VAULT_KEY", vault_key)
    monkeypatch.setenv("UBOT_VAULT_KEY_FILE", str(missing_key_file))
    return cfg_file, empty_env, demo_copy, vault_key


@pytest.mark.parametrize(
    ("raw_url", "secret_tokens", "expected_summary"),
    [
        (
            "ubot:mysecret99@127.0.0.1:5432/ubot",
            ("mysecret99",),
            "Invalid UBOT_DATABASE_URL format (<invalid-database-url>)",
        ),
        (
            "postgresql_psycopg://ubot:mysecret99@127.0.0.1:5432/ubot",
            ("mysecret99",),
            "Invalid UBOT_DATABASE_URL format (<invalid-database-url>)",
        ),
        (
            "postgresql+psycopg://ubot:my@secret99@127.0.0.1:5432/ubot",
            ("my@secret99", "secret99"),
            "Invalid UBOT_DATABASE_URL format (<invalid-database-url>)",
        ),
        (
            "postgresql+psycopg://ubot:my#secret99@127.0.0.1:5432/ubot",
            ("my#secret99", "secret99"),
            "Invalid UBOT_DATABASE_URL format (<invalid-database-url>)",
        ),
        (
            "postgresql+psycopg://ubot:5432#secret99@127.0.0.1:5432/ubot",
            ("5432#secret99", "secret99"),
            "Invalid UBOT_DATABASE_URL format (<invalid-database-url>)",
        ),
        (
            "postgresql+psycopg://ubot:mysecret99/ubot",
            ("mysecret99",),
            "Invalid UBOT_DATABASE_URL format (<invalid-database-url>)",
        ),
        (
            "postgresql+psycopg://ubot:mysecret99@127.0.0.1:notaport/ubot",
            ("mysecret99",),
            "Invalid UBOT_DATABASE_URL format (<invalid-database-url>)",
        ),
        (
            "postgresql+psycopg://ubot:mysecret99@127.0.0.1:99999/ubot",
            ("mysecret99",),
            "Invalid UBOT_DATABASE_URL format (<invalid-database-url>)",
        ),
        (
            "postgresql+psycopg://ubot:5432/mysecret99@127.0.0.1:5432/ubot",
            ("mysecret99",),
            "Invalid UBOT_DATABASE_URL format (<invalid-database-url>)",
        ),
        (
            "not-a-valid-dialect://u:my%40secret99@host/db",
            ("my%40secret99", "my@secret99"),
            "Unable to connect to PostgreSQL (host/db)",
        ),
    ],
)
def test_ubot_doctor_malformed_database_urls_never_crash_or_leak_secrets(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    raw_url: str,
    secret_tokens: tuple[str, ...],
    expected_summary: str,
) -> None:
    _setup_doctor_boundary_env(monkeypatch, tmp_path)
    monkeypatch.setenv("UBOT_DATABASE_URL", raw_url)

    runner = CliRunner()
    res = runner.invoke(cli_app, ["doctor", "--json"])
    assert res.exit_code != 0
    for token in secret_tokens:
        assert token not in res.output

    report = json.loads(res.output)
    assert report["ok"] is False
    checks = {c["name"]: c for c in report["checks"]}
    assert set(checks) == {"config", "database", "vault_key", "plugins"}
    assert checks["database"]["ok"] is False
    assert checks["database"]["summary"] == expected_summary
    assert checks["config"]["ok"] is True
    assert checks["vault_key"]["ok"] is True
    assert checks["plugins"]["ok"] is True


def test_ubot_doctor_malformed_yaml_redacts_secret_and_keeps_json_intact(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_doctor_boundary_env(monkeypatch, tmp_path)
    yaml_secret = "yaml-inline-secret-998877"
    bad_yaml = tmp_path / "malformed.yaml"
    bad_yaml.write_text(f'hmac_secret: "{yaml_secret}\nbad: [\n', encoding="utf-8")
    monkeypatch.setenv("UBOT_CONFIG_FILE", str(bad_yaml))

    res = CliRunner().invoke(cli_app, ["doctor", "--json"])
    assert res.exit_code != 0
    assert yaml_secret not in res.output
    checks = {c["name"]: c for c in json.loads(res.output)["checks"]}
    assert set(checks) == {"config", "database", "vault_key", "plugins"}
    assert checks["config"]["ok"] is False
    assert checks["database"]["ok"] is False
    assert checks["vault_key"]["ok"] is True
    assert checks["plugins"]["ok"] is False


def test_ubot_doctor_binary_vault_key_fails_cleanly_without_aborting_checks(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_doctor_boundary_env(monkeypatch, tmp_path)
    bin_vault_file = tmp_path / "binary.vault.key"
    bin_vault_file.write_bytes(b"\xff\xfe\x00\x80not-utf8-vault-secret")
    monkeypatch.delenv("UBOT_VAULT_KEY", raising=False)
    monkeypatch.setenv("UBOT_VAULT_KEY_FILE", str(bin_vault_file))

    res = CliRunner().invoke(cli_app, ["doctor", "--json"])
    assert res.exit_code != 0
    assert "not-utf8-vault-secret" not in res.output
    checks = {c["name"]: c for c in json.loads(res.output)["checks"]}
    assert set(checks) == {"config", "database", "vault_key", "plugins"}
    assert checks["vault_key"]["ok"] is False
    assert checks["plugins"]["ok"] is True


def test_ubot_doctor_binary_env_file_fails_cleanly_without_leaking_bytes(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_doctor_boundary_env(monkeypatch, tmp_path)
    bin_env_file = tmp_path / "binary.env"
    bin_env_file.write_bytes(b"\xff\xfe\x00\x80UBOT_VAULT_KEY=bin-env-secret")
    monkeypatch.setenv("UBOT_ENV_FILE", str(bin_env_file))

    res = CliRunner().invoke(cli_app, ["doctor", "--json"])
    assert res.exit_code != 0
    assert "bin-env-secret" not in res.output
    checks = {c["name"]: c for c in json.loads(res.output)["checks"]}
    assert set(checks) == {"config", "database", "vault_key", "plugins"}
    assert checks["config"]["ok"] is False
    assert checks["vault_key"]["ok"] is False


def test_ubot_doctor_scalar_yaml_section_fails_cleanly_with_valid_json(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_doctor_boundary_env(monkeypatch, tmp_path)
    scalar_cfg = tmp_path / "scalar.yaml"
    scalar_cfg.write_text("security: 123\n", encoding="utf-8")
    monkeypatch.setenv("UBOT_CONFIG_FILE", str(scalar_cfg))

    res = CliRunner().invoke(cli_app, ["doctor", "--json"])
    assert res.exit_code != 0
    checks = {c["name"]: c for c in json.loads(res.output)["checks"]}
    assert set(checks) == {"config", "database", "vault_key", "plugins"}
    assert checks["config"]["ok"] is False
    assert checks["plugins"]["ok"] is False
    assert checks["vault_key"]["ok"] is True


def test_ubot_doctor_non_string_database_url_fails_cleanly_with_valid_json(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    cfg_file, _empty_env, _demo_copy, _vault_key = _setup_doctor_boundary_env(monkeypatch, tmp_path)
    bad_db_cfg = tmp_path / "non_string_db.yaml"
    bad_db_cfg.write_text(
        cfg_file.read_text(encoding="utf-8") + "database_url: 12345\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("UBOT_CONFIG_FILE", str(bad_db_cfg))
    monkeypatch.delenv("UBOT_DATABASE_URL", raising=False)

    res = CliRunner().invoke(cli_app, ["doctor", "--json"])
    assert res.exit_code != 0
    checks = {c["name"]: c for c in json.loads(res.output)["checks"]}
    assert set(checks) == {"config", "database", "vault_key", "plugins"}
    assert checks["config"]["ok"] is False
    assert checks["database"]["ok"] is False
    assert checks["vault_key"]["ok"] is True
    assert checks["plugins"]["ok"] is True


def test_ubot_doctor_plugins_reports_hash_mismatch_and_missing_substring_id(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _cfg_file, _empty_env, demo_copy, _vault_key = _setup_doctor_boundary_env(
        monkeypatch,
        tmp_path,
        allowed_plugins={
            "demo-ops": "0" * 64,
            "ops": "1" * 64,
        },
    )
    assert (demo_copy / "plugin.yaml").is_file()

    runner = CliRunner()
    res = runner.invoke(cli_app, ["doctor", "--json"])
    assert res.exit_code != 0
    checks = {c["name"]: c for c in json.loads(res.output)["checks"]}
    plugin_check = checks["plugins"]
    assert plugin_check["ok"] is False
    detail = plugin_check["detail"] or ""
    assert "PLUGIN_HASH_MISMATCH" in detail
    assert "demo-ops" in detail
    assert "PLUGIN_MISSING: allowlisted plugin 'ops' was not found in plugin dirs" in detail
    assert "PLUGIN_MISSING: allowlisted plugin 'demo-ops'" not in detail


def test_ubot_plugin_list_malformed_yaml_exits_cleanly_without_secret_snippet(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _cfg_file, _empty_env, _demo_copy, _vault_key = _setup_doctor_boundary_env(
        monkeypatch, tmp_path
    )
    yaml_secret = "plugin-list-yaml-secret-7766"
    bad_yaml = tmp_path / "bad_plugin_core.yaml"
    bad_yaml.write_text(f'hmac_secret: "{yaml_secret}\nbad: [\n', encoding="utf-8")
    monkeypatch.setenv("UBOT_CONFIG_FILE", str(bad_yaml))

    runner = CliRunner()
    res = runner.invoke(cli_app, ["plugin", "list"])
    assert res.exit_code == 1
    assert res.exception is None or isinstance(res.exception, SystemExit)
    assert "Error:" in res.output
    assert "Traceback" not in res.output
    assert yaml_secret not in res.output

    scalar_cfg = tmp_path / "scalar_plugin_core.yaml"
    scalar_cfg.write_text("security: 123\n", encoding="utf-8")
    monkeypatch.setenv("UBOT_CONFIG_FILE", str(scalar_cfg))
    scalar_res = runner.invoke(cli_app, ["plugin", "list"])
    assert scalar_res.exit_code == 1
    assert scalar_res.exception is None or isinstance(scalar_res.exception, SystemExit)
    assert "Error:" in scalar_res.output
    assert "Traceback" not in scalar_res.output
