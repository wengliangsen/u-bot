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
from ubot.cli import _run_async
from ubot.cli import app as cli_app
from ubot.config import (
    AllowedPluginConfig,
    PluginsSettings,
    SecuritySettings,
    Settings,
    SkillsSettings,
)
from ubot.control.models import ActorRole, AuditPlane, AuditStatus
from ubot.db.engine import create_db_engine, create_session_factory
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


def _make_settings(*, enable_user_home_skills: bool = False) -> Settings:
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
        ),
        project_root=PROJECT_ROOT,
    )


@pytest.fixture
async def skills_api_client(
    db_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> AsyncIterator[httpx.AsyncClient]:
    fake_home = tmp_path / "fake_home"
    personal_dir = fake_home / ".agents" / "skills" / "personal-minimal"
    personal_dir.mkdir(parents=True)
    (personal_dir / "SKILL.md").write_text(
        "---\nname: personal-minimal\ndescription: Local home skill\n---\n\nPersonal body text.\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(Path, "home", lambda: fake_home)

    settings = _make_settings(enable_user_home_skills=False)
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
            yield client


async def test_skills_api_index_on_demand_load_traversal_blocking_and_audit(
    skills_api_client: httpx.AsyncClient,
    db_engine: AsyncEngine,
) -> None:
    client = skills_api_client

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
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    fake_home = tmp_path / "fake_home"
    personal_dir = fake_home / ".agents" / "skills" / "local-minimal"
    personal_dir.mkdir(parents=True)
    (personal_dir / "SKILL.md").write_text(
        "---\nname: local-minimal\ndescription: Minimal skill without tags or role\n---\n\n"
        "On-demand local body.\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(Path, "home", lambda: fake_home)

    settings = _make_settings(enable_user_home_skills=True)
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


def test_ubot_skill_cli_list_show_config_opt_in_and_audit_spans(
    db_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    del db_engine  # Fixture resets test tables before CLI runs.
    fake_home = tmp_path / "fake_home"
    personal_dir = fake_home / ".agents" / "skills" / "cli-personal"
    personal_dir.mkdir(parents=True)
    (personal_dir / "SKILL.md").write_text(
        "---\nname: cli-personal\ndescription: CLI local skill\n---\n\nCLI personal body.\n",
        encoding="utf-8",
    )
    empty_env = tmp_path / "empty.env"
    empty_env.write_text("", encoding="utf-8")

    # CLI must work without HMAC/JWT secrets
    monkeypatch.setattr(Path, "home", lambda: fake_home)
    monkeypatch.delenv("UBOT_HMAC_SECRET", raising=False)
    monkeypatch.delenv("UBOT_JWT_SECRET", raising=False)
    monkeypatch.setenv("UBOT_DATABASE_URL", TEST_DATABASE_URL)
    monkeypatch.setenv("UBOT_ENV_FILE", str(empty_env))
    monkeypatch.setenv("UBOT_PROJECT_ROOT", str(PROJECT_ROOT))
    monkeypatch.delenv("UBOT_ENABLE_USER_HOME_SKILLS", raising=False)

    runner = CliRunner()

    # Default list shows demo-ops-guide metadata only, hides body and user home skill
    list_res = runner.invoke(cli_app, ["skill", "list"])
    assert list_res.exit_code == 0, list_res.output
    assert "demo-ops-guide" in list_res.output
    assert "cli-personal" not in list_res.output
    assert "demo-ops/ping_asset" not in list_res.output

    # Explicit config opt-in via UBOT_ENABLE_USER_HOME_SKILLS discovers ~/.agents/skills/
    monkeypatch.setenv("UBOT_ENABLE_USER_HOME_SKILLS", "true")
    optin_res = runner.invoke(cli_app, ["skill", "list"])
    assert optin_res.exit_code == 0, optin_res.output
    assert "cli-personal" in optin_res.output
    monkeypatch.delenv("UBOT_ENABLE_USER_HOME_SKILLS", raising=False)

    # Show prints full body on demand and records AuditSpan in PostgreSQL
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

    # Path traversal rejected with non-zero exit code and audited as DENIED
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

    # Verify CLI on-demand reads and traversal denial were persisted to audit_spans
    async def _fetch_cli_spans() -> list[tuple[str, str, str | None, str]]:
        engine = create_db_engine(TEST_DATABASE_URL)
        try:
            async with engine.connect() as conn:
                rows = (
                    await conn.execute(
                        text(
                            "SELECT action, actor_id, skill_id, status FROM audit_spans "
                            "WHERE actor_id = 'cli:operator' ORDER BY created_at ASC"
                        )
                    )
                ).all()
            return [(r[0], r[1], r[2], r[3]) for r in rows]
        finally:
            await engine.dispose()

    assert _run_async(_fetch_cli_spans()) == [
        ("skill.load", "cli:operator", "demo-ops-guide", AuditStatus.COMPLETED.value),
        ("skill.load_reference", "cli:operator", "demo-ops-guide", AuditStatus.COMPLETED.value),
        ("skill.load_reference", "cli:operator", "demo-ops-guide", AuditStatus.DENIED.value),
    ]

    # Invalid --actor-id (blank, >128 chars, NUL) must be rejected cleanly without DB error
    for bad_actor in ("   ", "a" * 200, "cli\x00bad"):
        bad_actor_res = runner.invoke(
            cli_app,
            ["skill", "show", "demo-ops-guide", "--actor-id", bad_actor],
        )
        assert bad_actor_res.exit_code != 0
        assert bad_actor_res.exception is None or isinstance(bad_actor_res.exception, SystemExit)

    async def _count_blank_actors() -> int:
        engine = create_db_engine(TEST_DATABASE_URL)
        try:
            async with engine.connect() as conn:
                return int(
                    (
                        await conn.execute(
                            text("SELECT COUNT(*) FROM audit_spans WHERE trim(actor_id) = ''")
                        )
                    ).scalar_one()
                )
        finally:
            await engine.dispose()

    assert _run_async(_count_blank_actors()) == 0


async def test_skills_api_trailing_slash_redirects_and_sk_prefix_skill_id_not_redacted(
    db_engine: AsyncEngine,
    tmp_path: Path,
) -> None:
    sk_dir = tmp_path / "skills" / "sk-network-diagnostic"
    sk_dir.mkdir(parents=True)
    (sk_dir / "SKILL.md").write_text(
        "---\nname: sk-network-diagnostic\n"
        "description: Network diagnostic skill\n---\n\nRun check.\n",
        encoding="utf-8",
    )

    settings = _make_settings(enable_user_home_skills=False)
    settings.skills.directories = ["skills", "plugins", str(tmp_path / "skills")]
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
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://testserver",
            follow_redirects=False,
        ) as client:
            viewer = await _login(client, "viewer", "viewer-pass-123")
            headers = {"Authorization": f"Bearer {viewer['access_token']}"}

            # 1. Trailing slashes redirect 307 instead of 422 / false 403 DENIED audit
            slash_list = await client.get("/api/v1/skills/?role=executor", headers=headers)
            assert slash_list.status_code == 307
            assert slash_list.headers["location"] == "/api/v1/skills?role=executor"

            slash_detail = await client.get("/api/v1/skills/demo-ops-guide/", headers=headers)
            assert slash_detail.status_code == 307
            assert slash_detail.headers["location"] == "/api/v1/skills/demo-ops-guide"

            # 2. Valid sk-* skill_id is persisted verbatim in audit_spans.skill_id
            sk_resp = await client.get("/api/v1/skills/sk-network-diagnostic", headers=headers)
            assert sk_resp.status_code == 200, sk_resp.text
            sk_trace = sk_resp.json()["trace_id"]

            audit_repo = PostgresAuditSpanRepository(session_factory)
            spans = await audit_repo.list_by_trace(sk_trace)
            assert len(spans) == 1
            assert spans[0].skill_id == "sk-network-diagnostic"

            # Confirm trailing slash on valid id did not pollute audit_spans with DENIED
            async with db_engine.connect() as conn:
                denied_count = int(
                    (
                        await conn.execute(
                            text("SELECT COUNT(*) FROM audit_spans WHERE status = 'DENIED'")
                        )
                    ).scalar_one()
                )
            assert denied_count == 0
