from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncEngine
from typer.testing import CliRunner

from tests.conftest import TEST_DATABASE_URL, TEST_HMAC_SECRET, TEST_JWT_SECRET
from ubot.api.auth import hash_password
from ubot.cli import app as cli_app
from ubot.config import (
    AllowedPluginConfig,
    PluginsSettings,
    SecuritySettings,
    Settings,
    SkillsSettings,
)
from ubot.control.models import ActorRole, AuditPlane, AuditStatus
from ubot.db.engine import create_session_factory
from ubot.db.repositories import PostgresAuditSpanRepository, PostgresUserRepository
from ubot.execution.plugin_host import compute_plugin_sha256
from ubot.main import create_app

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEMO_PLUGIN_DIR = PROJECT_ROOT / "plugins" / "demo-ops"


async def _login(client: httpx.AsyncClient, username: str, password: str) -> dict[str, str]:
    resp = await client.post(
        "/api/v1/auth/login",
        json={"username": username, "password": password},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _make_settings(
    *,
    enable_user_home_skills: bool = False,
    user_home_skills_dir: Path | None = None,
) -> Settings:
    demo_hash = compute_plugin_sha256(DEMO_PLUGIN_DIR)
    return Settings(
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
        skills=SkillsSettings(
            directories=["skills", "plugins"],
            enable_user_home_skills=enable_user_home_skills,
            user_home_dir=str(user_home_skills_dir) if user_home_skills_dir is not None else None,
        ),
        project_root=PROJECT_ROOT,
    )


@pytest.fixture
async def skills_api_client(
    db_engine: AsyncEngine,
    tmp_path: Path,
) -> AsyncIterator[tuple[httpx.AsyncClient, Path]]:
    home_skills = tmp_path / "home_skills"
    personal_dir = home_skills / "personal-minimal"
    personal_dir.mkdir(parents=True)
    (personal_dir / "SKILL.md").write_text(
        "---\nname: personal-minimal\ndescription: Local home skill\n---\n\nPersonal body text.\n",
        encoding="utf-8",
    )

    settings = _make_settings(
        enable_user_home_skills=False,
        user_home_skills_dir=home_skills,
    )
    app = create_app(settings)
    async with app.router.lifespan_context(app):
        session_factory = create_session_factory(db_engine)
        user_repo = PostgresUserRepository(session_factory)
        await user_repo.ensure_user(
            username="viewer",
            password_hash=hash_password("viewer-pass-123"),
            role=ActorRole.VIEWER,
        )
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            yield client, home_skills


async def test_skills_api_index_on_demand_load_traversal_blocking_and_audit(
    skills_api_client: tuple[httpx.AsyncClient, Path],
    db_engine: AsyncEngine,
) -> None:
    client, _ = skills_api_client

    # 1. Unauthenticated requests rejected with 401
    assert (await client.get("/api/v1/skills")).status_code == 401
    assert (await client.get("/api/v1/skills/demo-ops-guide")).status_code == 401
    assert (
        await client.get(
            "/api/v1/skills/demo-ops-guide/references",
            params={"path": "references/demo-ops-checklist.md"},
        )
    ).status_code == 401

    viewer = await _login(client, "viewer", "viewer-pass-123")
    headers = {"Authorization": f"Bearer {viewer['access_token']}"}

    # 2. GET /api/v1/skills returns lightweight Frontmatter metadata only, excludes user home
    list_resp = await client.get("/api/v1/skills", headers=headers)
    assert list_resp.status_code == 200, list_resp.text
    skills = list_resp.json()["skills"]
    by_id = {item["skill_id"]: item for item in skills}

    assert "demo-ops-guide" in by_id
    assert "personal-minimal" not in by_id
    demo_meta = by_id["demo-ops-guide"]
    assert demo_meta["name"] == "demo-ops-guide"
    assert demo_meta["role"] == "executor"
    assert demo_meta["source"] == "project"
    assert "body" not in demo_meta
    assert "demo-ops 运维排障" not in list_resp.text

    # 3. GET /api/v1/skills/{skill_id} loads body on demand and persists AuditSpan with skill_id
    detail_resp = await client.get("/api/v1/skills/demo-ops-guide", headers=headers)
    assert detail_resp.status_code == 200, detail_resp.text
    detail = detail_resp.json()
    assert detail["skill_id"] == "demo-ops-guide"
    assert "demo-ops/ping_asset" in detail["body"]
    assert "references/demo-ops-checklist.md" in detail["references"]
    load_trace_id = detail["trace_id"]

    audit_repo = PostgresAuditSpanRepository(create_session_factory(db_engine))
    spans = await audit_repo.list_by_trace(load_trace_id)
    assert len(spans) == 1
    assert spans[0].plane is AuditPlane.DECISION
    assert spans[0].action == "skill.load"
    assert spans[0].actor_id == "user:viewer"
    assert spans[0].skill_id == "demo-ops-guide"
    assert spans[0].status is AuditStatus.COMPLETED

    # 4. GET /api/v1/skills/{skill_id}/references loads valid reference and persists AuditSpan
    ref_resp = await client.get(
        "/api/v1/skills/demo-ops-guide/references",
        params={"path": "references/demo-ops-checklist.md"},
        headers=headers,
    )
    assert ref_resp.status_code == 200, ref_resp.text
    ref_body = ref_resp.json()
    assert ref_body["skill_id"] == "demo-ops-guide"
    assert ref_body["path"] == "references/demo-ops-checklist.md"
    assert "intent_sha256" in ref_body["content"]
    ref_spans = await audit_repo.list_by_trace(ref_body["trace_id"])
    assert len(ref_spans) == 1
    assert ref_spans[0].action == "skill.load_reference"
    assert ref_spans[0].skill_id == "demo-ops-guide"
    assert ref_spans[0].status is AuditStatus.COMPLETED

    # 5. Path traversal attempts over HTTP are rejected with 403 and audited as DENIED
    bad_ref = await client.get(
        "/api/v1/skills/demo-ops-guide/references",
        params={"path": "../../backend/.env"},
        headers=headers,
    )
    assert bad_ref.status_code == 403, bad_ref.text
    assert bad_ref.json()["error_code"] == "SKILL_PATH_TRAVERSAL"
    denied_spans = await audit_repo.list_by_trace(bad_ref.json()["trace_id"])
    assert any(
        s.status is AuditStatus.DENIED and s.skill_id == "demo-ops-guide" for s in denied_spans
    )

    bad_skill = await client.get("/api/v1/skills/..%2F..%2F.env", headers=headers)
    assert bad_skill.status_code == 403, bad_skill.text
    assert bad_skill.json()["error_code"] == "SKILL_PATH_TRAVERSAL"

    # 6. Unknown skill / missing reference -> 404
    missing_skill = await client.get("/api/v1/skills/unknown-skill-id", headers=headers)
    assert missing_skill.status_code == 404
    assert missing_skill.json()["error_code"] == "SKILL_NOT_FOUND"

    missing_ref = await client.get(
        "/api/v1/skills/demo-ops-guide/references",
        params={"path": "references/does-not-exist.md"},
        headers=headers,
    )
    assert missing_ref.status_code == 404
    assert missing_ref.json()["error_code"] == "SKILL_REFERENCE_NOT_FOUND"


async def test_skills_api_discovers_user_home_minimal_skill_when_enabled(
    db_engine: AsyncEngine,
    tmp_path: Path,
) -> None:
    home_skills = tmp_path / "home_skills"
    personal_dir = home_skills / "local-minimal"
    personal_dir.mkdir(parents=True)
    (personal_dir / "SKILL.md").write_text(
        "---\nname: local-minimal\ndescription: Minimal skill without tags or role\n---\n\n"
        "On-demand local body.\n",
        encoding="utf-8",
    )

    settings = _make_settings(
        enable_user_home_skills=True,
        user_home_skills_dir=home_skills,
    )
    app = create_app(settings)
    async with app.router.lifespan_context(app):
        session_factory = create_session_factory(db_engine)
        user_repo = PostgresUserRepository(session_factory)
        await user_repo.ensure_user(
            username="viewer",
            password_hash=hash_password("viewer-pass-123"),
            role=ActorRole.VIEWER,
        )
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            viewer = await _login(client, "viewer", "viewer-pass-123")
            headers = {"Authorization": f"Bearer {viewer['access_token']}"}

            list_resp = await client.get("/api/v1/skills", headers=headers)
            assert list_resp.status_code == 200
            by_id = {item["skill_id"]: item for item in list_resp.json()["skills"]}
            assert "local-minimal" in by_id
            assert by_id["local-minimal"]["source"] == "user_home"
            assert by_id["local-minimal"]["tags"] == []
            assert by_id["local-minimal"]["role"] == "executor"

            detail_resp = await client.get("/api/v1/skills/local-minimal", headers=headers)
            assert detail_resp.status_code == 200
            assert "On-demand local body." in detail_resp.json()["body"]


def test_ubot_skill_cli_list_show_user_home_and_traversal_rejection(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    home_skills = tmp_path / "home_skills"
    personal_dir = home_skills / "cli-personal"
    personal_dir.mkdir(parents=True)
    (personal_dir / "SKILL.md").write_text(
        "---\nname: cli-personal\ndescription: CLI local skill\n---\n\nCLI personal body.\n",
        encoding="utf-8",
    )
    empty_env = tmp_path / "empty.env"
    empty_env.write_text("", encoding="utf-8")

    # CLI must work without HMAC/JWT secrets or DB connection
    monkeypatch.delenv("UBOT_HMAC_SECRET", raising=False)
    monkeypatch.delenv("UBOT_JWT_SECRET", raising=False)
    monkeypatch.setenv("UBOT_ENV_FILE", str(empty_env))
    monkeypatch.setenv("UBOT_PROJECT_ROOT", str(PROJECT_ROOT))
    monkeypatch.setenv("UBOT_USER_HOME_SKILLS_DIR", str(home_skills))
    monkeypatch.delenv("UBOT_ENABLE_USER_HOME_SKILLS", raising=False)

    runner = CliRunner()

    # Default list shows demo-ops-guide metadata only, hides body and user home skill
    list_res = runner.invoke(cli_app, ["skill", "list"])
    assert list_res.exit_code == 0, list_res.output
    assert "demo-ops-guide" in list_res.output
    assert "cli-personal" not in list_res.output
    assert "demo-ops/ping_asset" not in list_res.output

    # Explicit opt-in via flag discovers user home skill
    optin_res = runner.invoke(cli_app, ["skill", "list", "--include-user-home"])
    assert optin_res.exit_code == 0, optin_res.output
    assert "cli-personal" in optin_res.output

    # Show prints full body on demand
    show_res = runner.invoke(cli_app, ["skill", "show", "demo-ops-guide"])
    assert show_res.exit_code == 0, show_res.output
    assert "demo-ops/ping_asset" in show_res.output

    # Show --ref prints valid reference document
    ref_res = runner.invoke(
        cli_app,
        ["skill", "show", "demo-ops-guide", "--ref", "references/demo-ops-checklist.md"],
    )
    assert ref_res.exit_code == 0, ref_res.output
    assert "intent_sha256" in ref_res.output

    # Path traversal rejected with non-zero exit code
    trav_res = runner.invoke(
        cli_app,
        ["skill", "show", "demo-ops-guide", "--ref", "../../backend/.env"],
    )
    assert trav_res.exit_code != 0
    assert "SKILL_PATH_TRAVERSAL" in trav_res.output

    # Missing skill exits non-zero
    missing_res = runner.invoke(cli_app, ["skill", "show", "does-not-exist"])
    assert missing_res.exit_code != 0
    assert "SKILL_NOT_FOUND" in missing_res.output
