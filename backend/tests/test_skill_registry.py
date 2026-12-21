from __future__ import annotations

import sys
from pathlib import Path

import pytest

from ubot.agents.skill_registry import SkillRegistry, SkillRole, SkillSource
from ubot.config import load_settings
from ubot.control.errors import SecurityError
from ubot.control.models import AuditPlane, AuditSpan, AuditStatus
from ubot.execution.plugin_host import (
    LoadedPlugin,
    PluginPermissions,
    PluginSkillSpec,
)


class InMemoryAuditSpanRepository:
    def __init__(self) -> None:
        self.spans: list[AuditSpan] = []

    async def append(self, span: AuditSpan) -> AuditSpan:
        self.spans.append(span)
        return span

    async def list_by_trace(self, trace_id: str) -> list[AuditSpan]:
        return [span for span in self.spans if span.trace_id == trace_id]


def _write_skill(skill_dir: Path, content: str) -> Path:
    skill_dir.mkdir(parents=True, exist_ok=True)
    skill_file = skill_dir / "SKILL.md"
    skill_file.write_text(content, encoding="utf-8")
    return skill_file


def test_index_reads_frontmatter_only_and_supports_minimal_skill_md(tmp_path: Path) -> None:
    skills_dir = tmp_path / "skills"
    body_sentinel = "UNIQUE_BODY_SENTINEL_NEVER_IN_INDEX_998877"
    _write_skill(
        skills_dir / "minimal-runbook",
        (
            "---\n"
            "name: minimal-runbook\n"
            "description: Minimal generic SKILL.md without tags or role\n"
            "license: MIT\n"
            "---\n\n"
            f"# Full Body\n{body_sentinel}\n"
        ),
    )

    registry = SkillRegistry(controlled_dirs=[skills_dir])
    entries = registry.list_skills()

    assert len(entries) == 1
    entry = entries[0]
    assert entry.skill_id == "minimal-runbook"
    assert entry.name == "minimal-runbook"
    assert entry.description == "Minimal generic SKILL.md without tags or role"
    assert entry.tags == []
    assert entry.role is SkillRole.EXECUTOR
    assert entry.source is SkillSource.PROJECT
    assert entry.plugin_id is None
    assert not hasattr(entry, "body")
    assert body_sentinel not in entry.model_dump_json()


def test_user_home_skills_disabled_by_default_and_enabled_on_explicit_opt_in(
    tmp_path: Path,
) -> None:
    project_skills = tmp_path / "skills"
    home_skills = tmp_path / "home_agents_skills"

    _write_skill(
        project_skills / "shared-ops",
        "---\nname: shared-ops\ndescription: Controlled project skill\n---\n\nProject body.\n",
    )
    _write_skill(
        home_skills / "personal-helper",
        "---\nname: personal-helper\ndescription: Personal local skill\n---\n\nPersonal body.\n",
    )
    # Personal skill with same id as controlled project skill must NOT override project skill
    _write_skill(
        home_skills / "shared-ops",
        "---\nname: hijacked\ndescription: Should not override project\n---\n\nHijack body.\n",
    )

    # Default: enable_user_home_skills=False -> home skills ignored
    default_registry = SkillRegistry(
        controlled_dirs=[project_skills],
        enable_user_home_skills=False,
        user_home_skills_dir=home_skills,
    )
    assert [s.skill_id for s in default_registry.list_skills()] == ["shared-ops"]
    assert default_registry.list_skills()[0].description == "Controlled project skill"

    # Explicit opt-in: enable_user_home_skills=True -> discovers home skill, project still wins
    dev_registry = SkillRegistry(
        controlled_dirs=[project_skills],
        enable_user_home_skills=True,
        user_home_skills_dir=home_skills,
    )
    by_id = {s.skill_id: s for s in dev_registry.list_skills()}
    assert set(by_id) == {"shared-ops", "personal-helper"}
    assert by_id["personal-helper"].source is SkillSource.USER_HOME
    assert by_id["shared-ops"].source is SkillSource.PROJECT
    assert by_id["shared-ops"].description == "Controlled project skill"


def test_audited_plugin_skills_indexed_while_unaudited_plugins_ignored_and_project_wins(
    tmp_path: Path,
) -> None:
    project_skills = tmp_path / "skills"
    plugins_root = tmp_path / "plugins"

    # Audited plugin with both skills/*/SKILL.md and explicit plugin.yaml skills[].path
    audited_dir = plugins_root / "demo-ops"
    _write_skill(
        audited_dir / "skills" / "plugin-check",
        (
            "---\n"
            "name: plugin-check\n"
            "description: Audited plugin skill\n"
            "tags: [plugin]\n"
            "role: verifier\n"
            "---\n\n"
            "Plugin check body.\n"
        ),
    )
    explicit_md = audited_dir / "skills" / "triage.md"
    explicit_md.parent.mkdir(parents=True, exist_ok=True)
    explicit_md.write_text(
        "---\nname: explicit-triage\ndescription: Explicit manifest skill\n---\n\nTriage body.\n",
        encoding="utf-8",
    )
    # Same skill_id in plugin and project -> project must take precedence
    _write_skill(
        audited_dir / "skills" / "shared-override",
        "---\nname: plugin-ver\ndescription: From plugin\n---\n\nPlugin version.\n",
    )
    _write_skill(
        project_skills / "shared-override",
        "---\nname: project-ver\ndescription: From project\n---\n\nProject version.\n",
    )

    # Unaudited plugin sitting in plugins/ on disk (NOT in loaded_plugins)
    _write_skill(
        plugins_root / "rogue-plugin" / "skills" / "rogue-skill",
        "---\nname: rogue-skill\ndescription: Must never be indexed\n---\n\nRogue body.\n",
    )

    loaded_plugin = LoadedPlugin(
        id="demo-ops",
        name="Demo Ops",
        version="0.1.0",
        description="Audited demo plugin",
        sha256="a" * 64,
        verified=True,
        permissions=PluginPermissions(),
        tools=(),
        root_dir=audited_dir.resolve(),
        skills=(
            PluginSkillSpec(
                id="inspect-triage",
                role="approver",
                path="skills/triage.md",
            ),
        ),
    )

    registry = SkillRegistry(
        controlled_dirs=[project_skills],
        loaded_plugins=[loaded_plugin],
    )
    by_id = {s.skill_id: s for s in registry.list_skills()}

    assert "rogue-skill" not in by_id
    assert set(by_id) == {"plugin-check", "inspect-triage", "shared-override"}
    assert by_id["plugin-check"].source is SkillSource.PLUGIN
    assert by_id["plugin-check"].plugin_id == "demo-ops"
    assert by_id["plugin-check"].role is SkillRole.VERIFIER
    assert by_id["inspect-triage"].source is SkillSource.PLUGIN
    assert by_id["inspect-triage"].role is SkillRole.APPROVER
    assert by_id["shared-override"].source is SkillSource.PROJECT
    assert by_id["shared-override"].description == "From project"


async def test_load_skill_and_reference_enforce_path_boundary_and_record_audit_span(
    tmp_path: Path,
) -> None:
    skills_dir = tmp_path / "skills"
    skill_dir = skills_dir / "ops-guide"
    _write_skill(
        skill_dir,
        (
            "---\n"
            "name: ops-guide\n"
            "description: Guide with references\n"
            "tags: [ops, guide]\n"
            "role: executor\n"
            "---\n\n"
            "# Ops Guide Body\nFollow three-plane separation.\n"
        ),
    )
    ref_file = skill_dir / "references" / "checklist.md"
    ref_file.parent.mkdir(parents=True, exist_ok=True)
    ref_file.write_text("# Checklist\n1. Check KillSwitch.\n", encoding="utf-8")

    # Secret file outside skill root
    outside_secret = tmp_path / "secret.txt"
    outside_secret.write_text("TOP_SECRET_OUTSIDE_SKILL_ROOT", encoding="utf-8")

    audit_repo = InMemoryAuditSpanRepository()
    registry = SkillRegistry(controlled_dirs=[skills_dir], audit_repo=audit_repo)

    # 1. Legitimate body load records AuditSpan with skill_id
    detail = await registry.load_skill("ops-guide", actor_id="user:operator", trace_id="trace-1")
    assert detail.skill_id == "ops-guide"
    assert "# Ops Guide Body" in detail.body
    assert "name: ops-guide" not in detail.body
    assert detail.references == ["references/checklist.md"]
    assert len(audit_repo.spans) == 1
    span = audit_repo.spans[0]
    assert span.trace_id == "trace-1"
    assert span.plane is AuditPlane.DECISION
    assert span.action == "skill.load"
    assert span.actor_id == "user:operator"
    assert span.skill_id == "ops-guide"
    assert span.status is AuditStatus.COMPLETED

    # 2. Legitimate reference load records AuditSpan with skill_id
    ref = await registry.load_reference(
        "ops-guide",
        "references/checklist.md",
        actor_id="user:operator",
        trace_id="trace-2",
    )
    assert "Check KillSwitch" in ref.content
    assert ref.path == "references/checklist.md"
    assert len(audit_repo.spans) == 2
    assert audit_repo.spans[1].action == "skill.load_reference"
    assert audit_repo.spans[1].skill_id == "ops-guide"
    assert audit_repo.spans[1].status is AuditStatus.COMPLETED

    # 3. Path traversal attempts on skill_id and reference path are rejected with 403
    for bad_skill_id in ("../secret", "..\\secret", "ops-guide/../../secret"):
        with pytest.raises(SecurityError) as exc_info:
            await registry.load_skill(bad_skill_id, actor_id="user:operator", trace_id="trace-bad")
        assert exc_info.value.error_code == "SKILL_PATH_TRAVERSAL"
        assert exc_info.value.status_code == 403

    for bad_ref in (
        "../../secret.txt",
        "references/../../../secret.txt",
        str(outside_secret),
        "/etc/passwd",
        "references\\..\\..\\..\\secret.txt",
    ):
        with pytest.raises(SecurityError) as exc_info:
            await registry.load_reference(
                "ops-guide",
                bad_ref,
                actor_id="user:operator",
                trace_id="trace-trav",
            )
        assert exc_info.value.error_code == "SKILL_PATH_TRAVERSAL"
        assert exc_info.value.status_code == 403

    denied_spans = [s for s in audit_repo.spans if s.status is AuditStatus.DENIED]
    assert len(denied_spans) >= 1


async def test_symlink_or_junction_escape_rejected_on_reference_and_discovery(
    tmp_path: Path,
) -> None:
    skills_dir = tmp_path / "skills"
    skill_dir = skills_dir / "sym-guide"
    skill_file = _write_skill(
        skill_dir,
        "---\nname: sym-guide\ndescription: Link boundary test skill\n---\n\nSafe body.\n",
    )
    outside_dir = tmp_path / "outside_dir"
    outside_dir.mkdir()
    outside_secret = outside_dir / "secret.txt"
    outside_secret.write_text("SECRET_VIA_LINK", encoding="utf-8")

    refs_dir = skill_dir / "references"
    refs_dir.mkdir(parents=True, exist_ok=True)

    # Create a directory escape link (junction on Windows, symlink on POSIX)
    escape_ref_dir = refs_dir / "escape_dir"
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(outside_dir), str(escape_ref_dir))
    else:
        escape_ref_dir.symlink_to(outside_dir, target_is_directory=True)

    # Also place an escaping SKILL.md via directory link under skills/
    outside_skill = tmp_path / "outside_skill"
    _write_skill(
        outside_skill,
        "---\nname: escaped-skill\ndescription: Outside controlled root\n---\n\nEscaped.\n",
    )
    escape_skill_link = skills_dir / "escaped-skill"
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(outside_skill), str(escape_skill_link))
    else:
        escape_skill_link.symlink_to(outside_skill, target_is_directory=True)

    registry = SkillRegistry(controlled_dirs=[skills_dir])
    assert [s.skill_id for s in registry.list_skills()] == ["sym-guide"]

    detail = await registry.load_skill("sym-guide", actor_id="user:viewer", trace_id="trace-sym-1")
    # Escaping linked directory must never appear in listed references
    assert not any("escape_dir" in ref for ref in detail.references)

    with pytest.raises(SecurityError) as exc_info:
        await registry.load_reference(
            "sym-guide",
            "references/escape_dir/secret.txt",
            actor_id="user:viewer",
            trace_id="trace-sym-2",
        )
    assert exc_info.value.error_code == "SKILL_PATH_TRAVERSAL"
    assert exc_info.value.status_code == 403

    # If the OS also permits file symlinks, verify file-level symlink swap on SKILL.md
    file_link_supported = True
    try:
        skill_file.unlink()
        skill_file.symlink_to(outside_secret)
    except OSError:
        file_link_supported = False
    if file_link_supported:
        with pytest.raises(SecurityError) as exc_info2:
            await registry.load_skill("sym-guide", actor_id="user:viewer", trace_id="trace-sym-3")
        assert exc_info2.value.error_code == "SKILL_PATH_TRAVERSAL"
        assert exc_info2.value.status_code == 403


async def test_crlf_bom_frontmatter_and_scripts_dir_excluded_from_references(
    tmp_path: Path,
) -> None:
    skills_dir = tmp_path / "skills"
    skill_dir = skills_dir / "win-skill"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_bytes(
        (
            "\ufeff---\r\n"
            "name: win-skill\r\n"
            "description: CRLF with BOM\r\n"
            "---\r\n\r\n"
            "# Windows Body\r\nLine 2.\r\n"
        ).encode("utf-8")
    )
    script_file = skill_dir / "scripts" / "helper.py"
    script_file.parent.mkdir(parents=True)
    script_file.write_text("raise RuntimeError('must never execute')\n", encoding="utf-8")

    registry = SkillRegistry(controlled_dirs=[skills_dir])
    entries = registry.list_skills()
    assert len(entries) == 1
    assert entries[0].name == "win-skill"
    assert entries[0].tags == []
    assert entries[0].role is SkillRole.EXECUTOR

    detail = await registry.load_skill("win-skill", actor_id="user:viewer", trace_id="trace-win")
    assert detail.body.startswith("# Windows Body")
    assert detail.references == []


def test_settings_resolve_skill_sources_separates_plugins_root_and_honors_env_override(
    tmp_path: Path,
) -> None:
    cfg = tmp_path / "core.yaml"
    cfg.write_text(
        "plugins:\n  directories:\n    - plugins\n"
        "skills:\n  directories:\n    - skills\n    - plugins\n  enable_user_home_skills: false\n",
        encoding="utf-8",
    )
    env_file = tmp_path / ".env"
    env_file.write_text(
        "UBOT_HMAC_SECRET=" + ("h" * 32) + "\n"
        "UBOT_JWT_SECRET=" + ("j" * 32) + "\n"
        "UBOT_ENABLE_USER_HOME_SKILLS=false\n",
        encoding="utf-8",
    )
    settings = load_settings(
        config_path=cfg,
        env_path=env_file,
        environ={"UBOT_ENABLE_USER_HOME_SKILLS": "true"},
        project_root=tmp_path,
    )
    sources = settings.resolve_skill_sources()
    assert sources.enable_user_home_skills is True
    assert sources.include_audited_plugins is True
    assert sources.controlled_dirs == [tmp_path / "skills"]
    assert (tmp_path / "plugins") not in sources.controlled_dirs
