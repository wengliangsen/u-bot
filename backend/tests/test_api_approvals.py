from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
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
async def approval_api_client(db_engine: AsyncEngine) -> AsyncIterator[httpx.AsyncClient]:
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


async def test_write_confirm_requires_approval_and_enforces_admin_rbac(
    approval_api_client: httpx.AsyncClient,
    db_engine: AsyncEngine,
) -> None:
    op_auth = await _login(approval_api_client, "operator", "operator-pass-123")
    viewer_auth = await _login(approval_api_client, "viewer", "viewer-pass-123")
    admin_auth = await _login(approval_api_client, "admin", "admin-pass-123")

    op_headers = {"Authorization": f"Bearer {op_auth['access_token']}"}
    viewer_headers = {"Authorization": f"Bearer {viewer_auth['access_token']}"}
    admin_headers = {"Authorization": f"Bearer {admin_auth['access_token']}"}

    # 1. Operator triggers write_confirm tool -> 202 Accepted with approval_id + risk_summary
    exec_resp = await approval_api_client.post(
        "/api/v1/intents/execute",
        headers=op_headers,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "restart_demo_service",
            "arguments": {"service_name": "nvr-gateway"},
        },
    )
    assert exec_resp.status_code == 202, exec_resp.text
    exec_body = exec_resp.json()
    assert exec_body["status"] == "APPROVAL_REQUIRED"
    assert exec_body["verdict"] == "REQUIRE_APPROVAL"
    assert exec_body["risk_level"] == "write_confirm"
    approval_id = exec_body["approval_id"]
    assert approval_id
    assert exec_body["intent_sha256"]
    assert "restart_demo_service" in exec_body["risk_summary"]

    # 2. Viewer can inspect pending approvals list
    list_resp = await approval_api_client.get(
        "/api/v1/approvals?status=PENDING",
        headers=viewer_headers,
    )
    assert list_resp.status_code == 200, list_resp.text
    approvals = list_resp.json()["approvals"]
    assert len(approvals) == 1
    assert approvals[0]["id"] == approval_id
    assert approvals[0]["actor_id"] == "user:operator"
    assert approvals[0]["intent_sha256"] == exec_body["intent_sha256"]
    assert approvals[0]["arguments"] == {"service_name": "nvr-gateway"}

    # 3. Operator and Viewer are forbidden (403) from approving or rejecting
    for forbidden_headers in (op_headers, viewer_headers):
        resp_approve = await approval_api_client.post(
            f"/api/v1/approvals/{approval_id}/approve",
            headers=forbidden_headers,
        )
        assert resp_approve.status_code == 403
        assert resp_approve.json()["error_code"] == "RBAC_DENIED"

        resp_reject = await approval_api_client.post(
            f"/api/v1/approvals/{approval_id}/reject",
            headers=forbidden_headers,
            json={"reason": "unauthorized attempt"},
        )
        assert resp_reject.status_code == 403
        assert resp_reject.json()["error_code"] == "RBAC_DENIED"

    # 4. Admin approves -> issues single 60s ExecutionToken, executes tool, returns output
    approve_resp = await approval_api_client.post(
        f"/api/v1/approvals/{approval_id}/approve",
        headers=admin_headers,
    )
    assert approve_resp.status_code == 200, approve_resp.text
    approve_body = approve_resp.json()
    assert approve_body["approval"]["status"] == "TOKEN_ISSUED"
    assert approve_body["approval"]["approved_by"] == "user:admin"
    assert approve_body["output"]["service_name"] == "nvr-gateway"
    assert approve_body["output"]["status"] == "restarted"
    assert approve_body["trace_id"] == exec_body["trace_id"]

    # 5. Second approval attempt on same approval_id is rejected
    second_approve = await approval_api_client.post(
        f"/api/v1/approvals/{approval_id}/approve",
        headers=admin_headers,
    )
    assert second_approve.status_code == 409
    assert second_approve.json()["error_code"] == "APPROVAL_INVALID_STATE"

    # 6. Cross-plane AuditSpans persisted under the same trace_id
    audit_repo = PostgresAuditSpanRepository(create_session_factory(db_engine))
    spans = await audit_repo.list_by_trace(exec_body["trace_id"])
    planes = {span.plane for span in spans}
    assert planes == {AuditPlane.DECISION, AuditPlane.CONTROL, AuditPlane.EXECUTION}
    assert any(
        span.plane is AuditPlane.EXECUTION and span.status is AuditStatus.COMPLETED
        for span in spans
    )


async def test_admin_reject_and_expired_approval_block_execution(
    approval_api_client: httpx.AsyncClient,
    db_engine: AsyncEngine,
) -> None:
    op_auth = await _login(approval_api_client, "operator", "operator-pass-123")
    admin_auth = await _login(approval_api_client, "admin", "admin-pass-123")
    op_headers = {"Authorization": f"Bearer {op_auth['access_token']}"}
    admin_headers = {"Authorization": f"Bearer {admin_auth['access_token']}"}

    # 1. Create and reject an approval
    r1 = await approval_api_client.post(
        "/api/v1/intents/execute",
        headers=op_headers,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "restart_demo_service",
            "arguments": {"service_name": "core-dns"},
        },
    )
    assert r1.status_code == 202
    rejected_id = r1.json()["approval_id"]

    reject_resp = await approval_api_client.post(
        f"/api/v1/approvals/{rejected_id}/reject",
        headers=admin_headers,
        json={"reason": "变更窗口未到"},
    )
    assert reject_resp.status_code == 200, reject_resp.text
    assert reject_resp.json()["approval"]["status"] == "REJECTED"
    assert reject_resp.json()["approval"]["reject_reason"] == "变更窗口未到"

    reapprove = await approval_api_client.post(
        f"/api/v1/approvals/{rejected_id}/approve",
        headers=admin_headers,
    )
    assert reapprove.status_code == 409
    assert reapprove.json()["error_code"] == "APPROVAL_INVALID_STATE"

    # 2. Create another approval, backdate expires_at in DB, verify auto-expire blocks approve
    r2 = await approval_api_client.post(
        "/api/v1/intents/execute",
        headers=op_headers,
        json={
            "plugin_id": "demo-ops",
            "tool_name": "restart_demo_service",
            "arguments": {"service_name": "stale-gw"},
        },
    )
    assert r2.status_code == 202
    expired_id = r2.json()["approval_id"]

    past = datetime.now(UTC) - timedelta(minutes=5)
    async with db_engine.begin() as conn:
        await conn.execute(
            text("UPDATE approvals SET expires_at = :past WHERE id = :id"),
            {"past": past, "id": expired_id},
        )

    expired_approve = await approval_api_client.post(
        f"/api/v1/approvals/{expired_id}/approve",
        headers=admin_headers,
    )
    assert expired_approve.status_code == 409
    assert expired_approve.json()["error_code"] == "APPROVAL_EXPIRED"

    expired_list = await approval_api_client.get(
        "/api/v1/approvals?status=EXPIRED",
        headers=admin_headers,
    )
    assert expired_list.status_code == 200
    assert any(item["id"] == expired_id for item in expired_list.json()["approvals"])


async def test_jsonb_numeric_arguments_roundtrip_approves_cleanly(
    approval_api_client: httpx.AsyncClient,
) -> None:
    admin_auth = await _login(approval_api_client, "admin", "admin-pass-123")
    headers = {
        "Authorization": f"Bearer {admin_auth['access_token']}",
        "Content-Type": "application/json",
    }

    for raw_payload in (
        b'{"plugin_id":"demo-ops","tool_name":"restart_demo_service","arguments":{"service_name":"nvr-gateway","extra":1e16}}',
        b'{"plugin_id":"demo-ops","tool_name":"restart_demo_service","arguments":{"service_name":"nvr-gateway","offset":-0.0}}',
    ):
        submit_resp = await approval_api_client.post(
            "/api/v1/intents/execute",
            headers=headers,
            content=raw_payload,
        )
        assert submit_resp.status_code == 202, submit_resp.text
        approval_id = submit_resp.json()["approval_id"]

        approve_resp = await approval_api_client.post(
            f"/api/v1/approvals/{approval_id}/approve",
            headers=headers,
        )
        assert approve_resp.status_code == 200, approve_resp.text
        body = approve_resp.json()
        assert body["approval"]["status"] == "TOKEN_ISSUED"
        assert body["output"]["status"] == "restarted"


async def test_nul_byte_in_approval_id_and_surrogate_in_arguments_return_422_json(
    approval_api_client: httpx.AsyncClient,
) -> None:
    admin_auth = await _login(approval_api_client, "admin", "admin-pass-123")
    headers = {"Authorization": f"Bearer {admin_auth['access_token']}"}

    nul_approve = await approval_api_client.post(
        "/api/v1/approvals/abc%00def/approve",
        headers=headers,
    )
    assert nul_approve.status_code == 422, nul_approve.text
    assert nul_approve.json()["error_code"] == "VALIDATION_ERROR"

    nul_reject = await approval_api_client.post(
        "/api/v1/approvals/abc%00def/reject",
        headers=headers,
        json={"reason": "invalid"},
    )
    assert nul_reject.status_code == 422, nul_reject.text
    assert nul_reject.json()["error_code"] == "VALIDATION_ERROR"

    surrogate_exec = await approval_api_client.post(
        "/api/v1/intents/execute",
        headers={**headers, "Content-Type": "application/json"},
        content=(
            b'{"plugin_id":"demo-ops","tool_name":"restart_demo_service",'
            b'"arguments":{"service_name":"nvr-gateway","note":"\\uD800"}}'
        ),
    )
    assert surrogate_exec.status_code == 422, surrogate_exec.text
    assert surrogate_exec.json()["error_code"] == "VALIDATION_ERROR"
