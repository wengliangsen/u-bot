from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

import httpx
import jwt
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_DATABASE_URL, TEST_HMAC_SECRET, TEST_JWT_SECRET
from ubot.api.auth import decode_access_token
from ubot.config import AllowedPluginConfig, PluginsSettings, SecuritySettings, Settings
from ubot.control.errors import SecurityError
from ubot.control.models import ActorRole, AuditPlane, AuditStatus
from ubot.db.engine import create_session_factory
from ubot.db.repositories import PostgresAuditSpanRepository, PostgresUserRepository
from ubot.execution.plugin_host import compute_plugin_sha256
from ubot.main import create_app

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEMO_PLUGIN_DIR = PROJECT_ROOT / "plugins" / "demo-ops"


@pytest.fixture
async def api_client(db_engine: AsyncEngine) -> AsyncIterator[httpx.AsyncClient]:
    demo_hash = compute_plugin_sha256(DEMO_PLUGIN_DIR)
    settings = Settings(
        database_url=TEST_DATABASE_URL,
        hmac_secret=TEST_HMAC_SECRET,
        jwt_secret=TEST_JWT_SECRET,
        admin_password="admin-pass-123",
        security=SecuritySettings(
            token_ttl_sec=60,
            allowed_plugins={"demo-ops": AllowedPluginConfig(sha256=demo_hash)},
        ),
        plugins=PluginsSettings(directories=["plugins"]),
        project_root=PROJECT_ROOT,
    )
    app = create_app(settings)
    async with app.router.lifespan_context(app):
        # Seed operator and viewer accounts for RBAC verification
        from ubot.api.auth import hash_password

        user_repo = PostgresUserRepository(create_session_factory(db_engine))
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
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            yield client


async def _login(client: httpx.AsyncClient, username: str, password: str) -> dict[str, str]:
    resp = await client.post(
        "/api/v1/auth/login",
        json={"username": username, "password": password},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def test_health_endpoint_returns_ok(api_client: httpx.AsyncClient) -> None:
    resp = await api_client.get("/api/v1/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "database": "ok"}


async def test_login_and_rbac_enforcement(api_client: httpx.AsyncClient) -> None:
    # Unauthenticated request rejected with 401
    unauth = await api_client.get("/api/v1/plugins")
    assert unauth.status_code == 401
    assert unauth.json()["error_code"] == "UNAUTHORIZED"

    # Bad password rejected with 401
    bad_login = await api_client.post(
        "/api/v1/auth/login",
        json={"username": "admin", "password": "wrong-password"},
    )
    assert bad_login.status_code == 401
    assert bad_login.json()["error_code"] == "UNAUTHORIZED"

    # Admin, operator, viewer can log in and receive actor_id + role
    admin_auth = await _login(api_client, "admin", "admin-pass-123")
    assert admin_auth["actor_id"] == "user:admin"
    assert admin_auth["role"] == "admin"

    op_auth = await _login(api_client, "operator", "operator-pass-123")
    assert op_auth["actor_id"] == "user:operator"
    assert op_auth["role"] == "operator"

    viewer_auth = await _login(api_client, "viewer", "viewer-pass-123")
    assert viewer_auth["actor_id"] == "user:viewer"
    assert viewer_auth["role"] == "viewer"

    # Viewer can read plugins list
    plugins_resp = await api_client.get(
        "/api/v1/plugins",
        headers={"Authorization": f"Bearer {viewer_auth['access_token']}"},
    )
    assert plugins_resp.status_code == 200
    plugins_body = plugins_resp.json()
    assert len(plugins_body["plugins"]) == 1
    assert plugins_body["plugins"][0]["id"] == "demo-ops"
    assert plugins_body["plugins"][0]["verified"] is True

    # Viewer cannot execute tools -> 403 RBAC_DENIED
    exec_resp = await api_client.post(
        "/api/v1/intents/execute",
        headers={"Authorization": f"Bearer {viewer_auth['access_token']}"},
        json={
            "plugin_id": "demo-ops",
            "tool_name": "ping_asset",
            "arguments": {"target": "10.0.0.1"},
        },
    )
    assert exec_resp.status_code == 403
    assert exec_resp.json()["error_code"] == "RBAC_DENIED"


async def test_operator_executes_ping_asset_and_persists_audit_spans(
    api_client: httpx.AsyncClient,
    db_engine: AsyncEngine,
) -> None:
    op_auth = await _login(api_client, "operator", "operator-pass-123")
    headers = {"Authorization": f"Bearer {op_auth['access_token']}"}

    resp = await api_client.post(
        "/api/v1/intents/execute",
        headers=headers,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "ping_asset",
            "arguments": {"target": "10.0.0.8"},
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["actor_id"] == "user:operator"
    assert body["verdict"] == "ALLOW"
    assert body["risk_level"] == "read"
    assert body["output"] == {"target": "10.0.0.8", "reachable": True, "latency_ms": 2.4}
    assert body["trace_id"]
    assert body["intent_sha256"]

    audit_repo = PostgresAuditSpanRepository(create_session_factory(db_engine))
    spans = await audit_repo.list_by_trace(body["trace_id"])
    planes = {span.plane for span in spans}
    assert planes == {AuditPlane.DECISION, AuditPlane.CONTROL, AuditPlane.EXECUTION}
    assert all(span.actor_id == "user:operator" for span in spans)
    assert any(
        span.plane is AuditPlane.EXECUTION and span.status is AuditStatus.COMPLETED
        for span in spans
    )


async def test_admin_can_also_execute_ping_asset(api_client: httpx.AsyncClient) -> None:
    admin_auth = await _login(api_client, "admin", "admin-pass-123")
    resp = await api_client.post(
        "/api/v1/intents/execute",
        headers={"Authorization": f"Bearer {admin_auth['access_token']}"},
        json={
            "plugin_id": "demo-ops",
            "tool_name": "ping_asset",
            "arguments": {"target": "192.168.1.1"},
        },
    )
    assert resp.status_code == 200
    assert resp.json()["output"]["target"] == "192.168.1.1"


async def test_self_reported_risk_level_rejected_with_unified_error_envelope(
    api_client: httpx.AsyncClient,
) -> None:
    op_auth = await _login(api_client, "operator", "operator-pass-123")
    resp = await api_client.post(
        "/api/v1/intents/execute",
        headers={"Authorization": f"Bearer {op_auth['access_token']}"},
        json={
            "plugin_id": "demo-ops",
            "tool_name": "ping_asset",
            "arguments": {"target": "10.0.0.1"},
            "risk_level": "read",
        },
    )
    assert resp.status_code == 422
    body = resp.json()
    assert body["error_code"] == "VALIDATION_ERROR"
    assert body["trace_id"]


async def test_tool_timeout_returns_504_json_and_records_audit_error(
    db_engine: AsyncEngine,
    tmp_path: Path,
) -> None:
    plugins_dir = tmp_path / "plugins"
    pdir = plugins_dir / "slow-ops"
    (pdir / "tools").mkdir(parents=True)
    (pdir / "plugin.yaml").write_text(
        "apiVersion: ubot/v1\nid: slow-ops\nname: Slow Ops\nversion: 0.1.0\n"
        "tools:\n  - name: hang_tool\n    entrypoint: 'tools.slow:hang_tool'\n"
        "    risk_level: read\n    timeout_sec: 1\n",
        encoding="utf-8",
    )
    (pdir / "tools" / "slow.py").write_text(
        "from __future__ import annotations\nimport asyncio\nfrom typing import Any\n"
        "async def hang_tool(arguments: dict[str, Any], ctx: Any) -> dict[str, Any]:\n"
        "    await asyncio.sleep(2.0)\n    return {'ok': True}\n",
        encoding="utf-8",
    )
    settings = Settings(
        database_url=TEST_DATABASE_URL,
        hmac_secret=TEST_HMAC_SECRET,
        jwt_secret=TEST_JWT_SECRET,
        admin_password="admin-pass-123",
        security=SecuritySettings(
            token_ttl_sec=60,
            allowed_plugins={"slow-ops": AllowedPluginConfig(sha256=compute_plugin_sha256(pdir))},
        ),
        plugins=PluginsSettings(directories=[str(plugins_dir)]),
        project_root=tmp_path,
    )
    app = create_app(settings)
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            auth = await _login(client, "admin", "admin-pass-123")
            resp = await client.post(
                "/api/v1/intents/execute",
                headers={"Authorization": f"Bearer {auth['access_token']}"},
                json={"plugin_id": "slow-ops", "tool_name": "hang_tool", "arguments": {}},
            )
    assert resp.status_code == 504
    body = resp.json()
    assert body["error_code"] == "TOOL_TIMEOUT"
    assert body["trace_id"]

    audit_repo = PostgresAuditSpanRepository(create_session_factory(db_engine))
    spans = await audit_repo.list_by_trace(body["trace_id"])
    failed = [
        s for s in spans if s.plane is AuditPlane.EXECUTION and s.status is AuditStatus.FAILED
    ]
    assert len(failed) == 1
    assert "timed out" in str(failed[0].payload_json.get("error", "")).lower()


async def test_pg_incompatible_json_inputs_return_422_validation_error(
    api_client: httpx.AsyncClient,
) -> None:
    op_auth = await _login(api_client, "operator", "operator-pass-123")
    headers = {
        "Authorization": f"Bearer {op_auth['access_token']}",
        "Content-Type": "application/json",
    }

    r_nul_login = await api_client.post(
        "/api/v1/auth/login",
        json={"username": "admin\u0000", "password": "x"},
    )
    assert r_nul_login.status_code == 422
    assert r_nul_login.json()["error_code"] == "VALIDATION_ERROR"

    r_nul_arg = await api_client.post(
        "/api/v1/intents/execute",
        headers=headers,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "ping_asset",
            "arguments": {"target": "10.0.0.1\u0000"},
        },
    )
    assert r_nul_arg.status_code == 422
    assert r_nul_arg.json()["error_code"] == "VALIDATION_ERROR"

    for raw_payload in (
        b'{"plugin_id":"demo-ops","tool_name":"ping_asset","arguments":{"target":"10.0.0.1","x":NaN}}',
        b'{"plugin_id":"demo-ops","tool_name":"ping_asset","arguments":{"target":"10.0.0.1","x":1e500}}',
    ):
        resp = await api_client.post(
            "/api/v1/intents/execute",
            headers=headers,
            content=raw_payload,
        )
        assert resp.status_code == 422
        assert resp.json()["error_code"] == "VALIDATION_ERROR"


async def test_deactivated_or_demoted_user_jwt_and_no_exp_rejected(
    api_client: httpx.AsyncClient,
    db_engine: AsyncEngine,
) -> None:
    op_auth = await _login(api_client, "operator", "operator-pass-123")
    headers = {"Authorization": f"Bearer {op_auth['access_token']}"}

    # Deactivate user in DB -> existing JWT must be rejected with 401
    async with db_engine.begin() as conn:
        await conn.execute(text("UPDATE users SET is_active = false WHERE username = 'operator'"))
    r_deact = await api_client.post(
        "/api/v1/intents/execute",
        headers=headers,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "ping_asset",
            "arguments": {"target": "10.0.0.1"},
        },
    )
    assert r_deact.status_code == 401
    assert r_deact.json()["error_code"] == "UNAUTHORIZED"

    # Re-enable but demote to viewer -> existing operator JWT must be rejected with 403
    async with db_engine.begin() as conn:
        await conn.execute(
            text("UPDATE users SET is_active = true, role = 'viewer' WHERE username = 'operator'")
        )
    r_demoted = await api_client.post(
        "/api/v1/intents/execute",
        headers=headers,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "ping_asset",
            "arguments": {"target": "10.0.0.1"},
        },
    )
    assert r_demoted.status_code == 403
    assert r_demoted.json()["error_code"] == "RBAC_DENIED"

    # JWT missing exp claim must be rejected
    no_exp_token = jwt.encode(
        {"sub": "u1", "username": "operator", "actor_id": "user:operator", "role": "admin"},
        TEST_JWT_SECRET,
        algorithm="HS256",
    )
    with pytest.raises(SecurityError) as exc_no_exp:
        decode_access_token(no_exp_token, jwt_secret=TEST_JWT_SECRET)
    assert exc_no_exp.value.error_code == "UNAUTHORIZED"
