from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_DATABASE_URL, TEST_HMAC_SECRET, TEST_JWT_SECRET
from ubot.api.auth import hash_password
from ubot.config import AllowedPluginConfig, PluginsSettings, SecuritySettings, Settings
from ubot.control.models import ActorRole, AuditPlane, AuditStatus
from ubot.db.engine import create_session_factory
from ubot.db.repositories import PostgresAuditSpanRepository, PostgresUserRepository
from ubot.execution.plugin_host import compute_plugin_sha256
from ubot.main import create_app

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEMO_PLUGIN_DIR = PROJECT_ROOT / "plugins" / "demo-ops"


@pytest.fixture
async def ks_api_client(db_engine: AsyncEngine) -> AsyncIterator[httpx.AsyncClient]:
    demo_hash = compute_plugin_sha256(DEMO_PLUGIN_DIR)
    settings = Settings(
        database_url=TEST_DATABASE_URL,
        hmac_secret=TEST_HMAC_SECRET,
        jwt_secret=TEST_JWT_SECRET,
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


async def test_kill_switch_api_rbac_persistence_and_503_write_blocking(
    ks_api_client: httpx.AsyncClient,
    db_engine: AsyncEngine,
) -> None:
    # Unauthenticated GET rejected with 401
    unauth = await ks_api_client.get("/api/v1/system/kill-switch")
    assert unauth.status_code == 401
    assert unauth.json()["error_code"] == "UNAUTHORIZED"

    viewer_auth = await _login(ks_api_client, "viewer", "viewer-pass-123")
    op_auth = await _login(ks_api_client, "operator", "operator-pass-123")
    admin_auth = await _login(ks_api_client, "admin", "admin-pass-123")

    viewer_headers = {"Authorization": f"Bearer {viewer_auth['access_token']}"}
    op_headers = {"Authorization": f"Bearer {op_auth['access_token']}"}
    admin_headers = {"Authorization": f"Bearer {admin_auth['access_token']}"}

    # Viewer can read initial inactive status
    init_resp = await ks_api_client.get("/api/v1/system/kill-switch", headers=viewer_headers)
    assert init_resp.status_code == 200, init_resp.text
    assert init_resp.json()["active"] is False

    # Viewer and operator cannot toggle KillSwitch -> 403 RBAC_DENIED
    for forbidden_headers in (viewer_headers, op_headers):
        forbidden = await ks_api_client.put(
            "/api/v1/system/kill-switch",
            headers=forbidden_headers,
            json={"active": True, "reason": "unauthorized toggle"},
        )
        assert forbidden.status_code == 403
        assert forbidden.json()["error_code"] == "RBAC_DENIED"

    # Admin blank reason -> 422 VALIDATION_ERROR
    blank_resp = await ks_api_client.put(
        "/api/v1/system/kill-switch",
        headers=admin_headers,
        json={"active": True, "reason": "   "},
    )
    assert blank_resp.status_code == 422
    assert blank_resp.json()["error_code"] == "VALIDATION_ERROR"

    # Operator creates a PENDING write approval before KillSwitch is activated
    pre_approval = await ks_api_client.post(
        "/api/v1/intents/execute",
        headers=op_headers,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "restart_demo_service",
            "arguments": {"service_name": "edge-proxy"},
        },
    )
    assert pre_approval.status_code == 202, pre_approval.text
    pending_id = pre_approval.json()["approval_id"]
    pending_trace_id = pre_approval.json()["trace_id"]

    # Admin enables KillSwitch -> 200, persisted in DB, audited
    enable_resp = await ks_api_client.put(
        "/api/v1/system/kill-switch",
        headers=admin_headers,
        json={"active": True, "reason": "发现异常变更，立即切入全只读保护"},
    )
    assert enable_resp.status_code == 200, enable_resp.text
    enable_body = enable_resp.json()
    assert enable_body["active"] is True
    assert enable_body["updated_by"] == "user:admin"
    assert enable_body["reason"] == "发现异常变更，立即切入全只读保护"
    assert enable_body["updated_at"] is not None

    # Viewer immediately sees active=true
    check_resp = await ks_api_client.get("/api/v1/system/kill-switch", headers=viewer_headers)
    assert check_resp.status_code == 200
    assert check_resp.json()["active"] is True

    # Write intent is immediately blocked at PolicyEngine with 503 KILL_SWITCH_ACTIVE
    blocked_exec = await ks_api_client.post(
        "/api/v1/intents/execute",
        headers=op_headers,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "restart_demo_service",
            "arguments": {"service_name": "nvr-gateway"},
        },
    )
    assert blocked_exec.status_code == 503, blocked_exec.text
    assert blocked_exec.json()["error_code"] == "KILL_SWITCH_ACTIVE"

    # Approving earlier PENDING write approval is also blocked with 503 KILL_SWITCH_ACTIVE
    # and carries the Approval's trace_id matching the persisted AuditSpan
    blocked_approve = await ks_api_client.post(
        f"/api/v1/approvals/{pending_id}/approve",
        headers=admin_headers,
    )
    assert blocked_approve.status_code == 503, blocked_approve.text
    assert blocked_approve.json()["error_code"] == "KILL_SWITCH_ACTIVE"
    assert blocked_approve.json()["trace_id"] == pending_trace_id

    # Read tool (ping_asset) continues working normally while KillSwitch is active
    read_resp = await ks_api_client.post(
        "/api/v1/intents/execute",
        headers=op_headers,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "ping_asset",
            "arguments": {"target": "10.0.0.1"},
        },
    )
    assert read_resp.status_code == 200, read_resp.text
    assert read_resp.json()["output"]["reachable"] is True

    # Admin disables KillSwitch -> write operations and pending approvals recover immediately
    disable_resp = await ks_api_client.put(
        "/api/v1/system/kill-switch",
        headers=admin_headers,
        json={"active": False, "reason": "隐患排除，恢复写操作"},
    )
    assert disable_resp.status_code == 200, disable_resp.text
    assert disable_resp.json()["active"] is False

    resumed_approve = await ks_api_client.post(
        f"/api/v1/approvals/{pending_id}/approve",
        headers=admin_headers,
    )
    assert resumed_approve.status_code == 200, resumed_approve.text
    assert resumed_approve.json()["output"]["service_name"] == "edge-proxy"
    assert resumed_approve.json()["output"]["status"] == "restarted"

    # Verify AuditSpans recorded both kill_switch.enable and kill_switch.disable
    async with db_engine.connect() as conn:
        actions = (
            await conn.execute(
                text(
                    "SELECT action, actor_id, status FROM audit_spans "
                    "WHERE action LIKE 'kill_switch.%' ORDER BY created_at ASC"
                )
            )
        ).all()
    assert [(a[0], a[1], a[2]) for a in actions] == [
        ("kill_switch.enable", "user:admin", AuditStatus.COMPLETED.value),
        ("kill_switch.disable", "user:admin", AuditStatus.COMPLETED.value),
    ]

    # Verify blocked write intent trace persisted CONTROL DENIED span
    audit_repo = PostgresAuditSpanRepository(create_session_factory(db_engine))
    blocked_trace = blocked_exec.json()["trace_id"]
    spans = await audit_repo.list_by_trace(blocked_trace)
    assert any(
        s.plane is AuditPlane.CONTROL
        and s.status is AuditStatus.DENIED
        and s.payload_json.get("reason_code") == "KILL_SWITCH_ACTIVE"
        for s in spans
    )
