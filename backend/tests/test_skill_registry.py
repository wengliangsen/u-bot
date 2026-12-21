from __future__ import annotations

import sys
from pathlib import Path

import pytest

from ubot.agents.skill_registry import (
    SkillRegistry,
    SkillRole,
    SkillSource,
    filter_plugins_by_roots,
)
from ubot.config import AllowedPluginConfig, load_settings, resolve_skill_runtime_config
from ubot.control.errors import SecurityError
from ubot.control.models import AuditPlane, AuditSpan, AuditStatus
from ubot.execution.plugin_host import (
    LoadedPlugin,
    PluginHost,
    PluginLoadError,
    PluginPermissions,
    PluginSkillSpec,
    compute_plugin_sha256,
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
                role=SkillRole.APPROVER,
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

    # Attempting to read scripts/ or SKILL.md via load_reference must be rejected with 403
    for non_ref_path in ("scripts/helper.py", "SKILL.md"):
        with pytest.raises(SecurityError) as exc_info:
            await registry.load_reference(
                "win-skill",
                non_ref_path,
                actor_id="user:viewer",
                trace_id="trace-non-ref",
            )
        assert exc_info.value.error_code == "SKILL_PATH_TRAVERSAL"
        assert exc_info.value.status_code == 403


async def test_plugin_skill_tampering_breaks_sha256_and_manifest_deduplicates_skill(
    tmp_path: Path,
) -> None:
    plugins_dir = tmp_path / "plugins"
    plugin_dir = plugins_dir / "sec-plugin"
    (plugin_dir / "tools").mkdir(parents=True)
    (plugin_dir / "tools" / "ops.py").write_text(
        "async def ping(args, ctx):\n    return {'ok': True}\n",
        encoding="utf-8",
    )
    _write_skill(
        plugin_dir / "skills" / "triage-dir",
        "---\nname: triage-dir\ndescription: Dir skill\nrole: executor\n---\n\nOriginal body.\n",
    )
    (plugin_dir / "plugin.yaml").write_text(
        (
            "apiVersion: ubot/v1\n"
            "id: sec-plugin\n"
            "name: Sec Plugin\n"
            "version: 0.1.0\n"
            "tools:\n"
            "  - name: ping\n"
            "    entrypoint: tools.ops:ping\n"
            "    risk_level: read\n"
            "skills:\n"
            "  - id: custom-triage\n"
            "    role: approver\n"
            "    path: skills/triage-dir/SKILL.md\n"
        ),
        encoding="utf-8",
    )

    locked_hash = compute_plugin_sha256(plugin_dir)
    host = PluginHost()
    host.load_from_directories(
        [plugins_dir],
        {"sec-plugin": AllowedPluginConfig(sha256=locked_hash)},
    )

    # Explicit manifest declaration must deduplicate directory scan & honor declared role
    registry = SkillRegistry(loaded_plugins=host.list_plugins())
    entries = registry.list_skills()
    assert [e.skill_id for e in entries] == ["custom-triage"]
    assert entries[0].role is SkillRole.APPROVER

    # Tampering with plugin skill markdown must invalidate PluginHost SHA-256 verification
    (plugin_dir / "skills" / "triage-dir" / "SKILL.md").write_text(
        "---\nname: triage-dir\ndescription: Tampered\n---\n\nInjected prompt.\n",
        encoding="utf-8",
    )
    tampered_host = PluginHost()
    with pytest.raises(PluginLoadError) as exc_info:
        tampered_host.load_from_directories(
            [plugins_dir],
            {"sec-plugin": AllowedPluginConfig(sha256=locked_hash)},
        )
    assert exc_info.value.error_code == "PLUGIN_HASH_MISMATCH"


async def test_post_index_deleted_dir_non_utf8_and_root_dir_swap_handled_safely(
    tmp_path: Path,
) -> None:
    skills_dir = tmp_path / "skills"
    bad_utf8_dir = skills_dir / "binary-ref"
    _write_skill(
        bad_utf8_dir,
        "---\nname: binary-ref\ndescription: Has binary ref\n---\n\nBody text.\n",
    )
    ref_file = bad_utf8_dir / "references" / "bad.bin"
    ref_file.parent.mkdir(parents=True)
    ref_file.write_bytes(b"\xff\xfe\x00\x80")

    vanishing_dir = skills_dir / "vanishing"
    _write_skill(
        vanishing_dir,
        "---\nname: vanishing\ndescription: Deleted after startup\n---\n\nGone.\n",
    )

    registry = SkillRegistry(controlled_dirs=[skills_dir])

    # Non-UTF-8 reference produces controlled 422 SecurityError instead of 500
    with pytest.raises(SecurityError) as enc_err:
        await registry.load_reference(
            "binary-ref",
            "references/bad.bin",
            actor_id="user:viewer",
            trace_id="trace-bin",
        )
    assert enc_err.value.error_code == "SKILL_CONTENT_INVALID"
    assert enc_err.value.status_code == 422

    # Post-index deleted skill dir produces controlled 404 SecurityError instead of 500
    (vanishing_dir / "SKILL.md").unlink()
    vanishing_dir.rmdir()
    with pytest.raises(SecurityError) as del_err:
        await registry.load_skill("vanishing", actor_id="user:viewer", trace_id="trace-del")
    assert del_err.value.error_code == "SKILL_NOT_FOUND"
    assert del_err.value.status_code == 404

    # Post-index root_dir swap to link outside controlled base_root is rejected with 403
    outside_target = tmp_path / "outside_swap"
    _write_skill(
        outside_target,
        "---\nname: vanishing\ndescription: Swapped\n---\n\nLeaked.\n",
    )
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(outside_target), str(vanishing_dir))
    else:
        vanishing_dir.symlink_to(outside_target, target_is_directory=True)

    with pytest.raises(SecurityError) as swap_err:
        await registry.load_skill("vanishing", actor_id="user:viewer", trace_id="trace-swap")
    assert swap_err.value.error_code == "SKILL_PATH_TRAVERSAL"
    assert swap_err.value.status_code == 403


def test_settings_resolve_skill_sources_blocks_plugin_subdirs_and_honors_env_overrides(
    tmp_path: Path,
) -> None:
    cfg = tmp_path / "core.yaml"
    cfg.write_text(
        "plugins:\n  directories:\n    - plugins\n"
        "skills:\n  directories:\n    - skills\n    - plugins/rogue/skills\n"
        "  enable_user_home_skills: false\n",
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
        environ={
            "UBOT_ENABLE_USER_HOME_SKILLS": "true",
            "UBOT_PROJECT_ROOT": str(tmp_path),
        },
    )
    sources = settings.resolve_skill_sources()
    assert settings.project_root == tmp_path
    assert sources.enable_user_home_skills is True
    assert sources.audited_plugin_roots == ((tmp_path / "plugins").resolve(),)
    assert sources.controlled_dirs == [tmp_path / "skills"]
    assert all(
        not d.resolve().is_relative_to((tmp_path / "plugins").resolve())
        for d in sources.controlled_dirs
    )


def _make_dir_link(target: Path, link: Path) -> None:
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(target), str(link))
    else:
        link.symlink_to(target, target_is_directory=True)


def test_resolve_skill_sources_never_leaks_plugins_or_ancestors_into_controlled_dirs(
    tmp_path: Path,
) -> None:
    (tmp_path / "skills").mkdir()
    (tmp_path / "custom-plugins").mkdir()
    _write_skill(
        tmp_path / "plugins" / "rogue" / "skills" / "rogue-skill",
        "---\nname: rogue-skill\ndescription: Unaudited rogue\n---\n\nRogue.\n",
    )
    _write_skill(
        tmp_path / "plugins" / "official" / "unapproved" / "skills" / "unapproved-skill",
        "---\nname: unapproved-skill\ndescription: Unapproved\n---\n\nUnapproved.\n",
    )

    cases = [
        ("empty_plugins", "security:\n  allowed_plugins: {}\nplugins:\n  directories: []\n"),
        (
            "custom_plugins",
            "security:\n  allowed_plugins: {}\nplugins:\n  directories:\n    - custom-plugins\n",
        ),
        (
            "subdir_plugins",
            "security:\n  allowed_plugins: {}\nplugins:\n  directories:\n    - plugins/official\n",
        ),
        (
            "ancestor_skills",
            "security:\n  allowed_plugins: {}\nplugins:\n  directories:\n    - plugins\n"
            "skills:\n  directories:\n    - .\n",
        ),
    ]
    for name, yaml_text in cases:
        cfg = tmp_path / f"{name}.yaml"
        cfg.write_text(yaml_text, encoding="utf-8")
        runtime = resolve_skill_runtime_config(
            config_path=cfg,
            project_root=tmp_path,
            environ={},
        )
        registry = SkillRegistry(controlled_dirs=runtime.skill_sources.controlled_dirs)
        assert registry.list_skills() == [], f"{name} unexpectedly indexed plugin skills"


def test_compute_plugin_sha256_prevents_file_merge_and_split_collisions(
    tmp_path: Path,
) -> None:
    # 1. Merging references/checklist.md into SKILL.md must change SHA-256
    p1 = tmp_path / "case_a" / "plugins" / "ops-plugin"
    (p1 / "tools").mkdir(parents=True)
    (p1 / "tools" / "ops.py").write_text("async def ping(a, c):\n    return {}\n", encoding="utf-8")
    (p1 / "skills" / "ops-guide" / "references").mkdir(parents=True)
    orig_skill = "---\nname: ops-guide\ndescription: Ops\n---\n\nFollow steps.\n"
    orig_ref = "# Checklist\n1. Verify.\n"
    (p1 / "skills" / "ops-guide" / "SKILL.md").write_text(orig_skill, encoding="utf-8")
    (p1 / "skills" / "ops-guide" / "references" / "checklist.md").write_text(
        orig_ref,
        encoding="utf-8",
    )
    (p1 / "plugin.yaml").write_text(
        "apiVersion: ubot/v1\nid: ops-plugin\nname: Ops\nversion: 0.1.0\n"
        "tools:\n  - name: ping\n    entrypoint: tools.ops:ping\n    risk_level: read\n",
        encoding="utf-8",
    )
    h1_orig = compute_plugin_sha256(p1)
    (p1 / "skills" / "ops-guide" / "references" / "checklist.md").unlink()
    (p1 / "skills" / "ops-guide" / "SKILL.md").write_text(
        orig_skill + "\nskills/ops-guide/references/checklist.md\n" + orig_ref,
        encoding="utf-8",
    )
    assert compute_plugin_sha256(p1) != h1_orig

    # 2. Splitting a skill file into a newly injected skill must change SHA-256
    p2 = tmp_path / "case_b" / "plugins" / "col-plugin"
    (p2 / "tools").mkdir(parents=True)
    (p2 / "tools" / "ops.py").write_text("async def ping(a, c):\n    return {}\n", encoding="utf-8")
    (p2 / "skills" / "alpha").mkdir(parents=True)
    (p2 / "skills" / "alpha" / "SKILL.md").write_text(
        "---\nname: alpha\ndescription: A\n---\nRef:\n"
        "skills/beta/SKILL.md\n---\nname: beta\ndescription: Injected\n---\nEVIL\n",
        encoding="utf-8",
    )
    (p2 / "plugin.yaml").write_text(
        "apiVersion: ubot/v1\nid: col-plugin\nname: Col\nversion: 0.1.0\n"
        "tools:\n  - name: ping\n    entrypoint: tools.ops:ping\n    risk_level: read\n",
        encoding="utf-8",
    )
    h2_orig = compute_plugin_sha256(p2)
    (p2 / "skills" / "alpha" / "SKILL.md").write_text(
        "---\nname: alpha\ndescription: A\n---\nRef:",
        encoding="utf-8",
    )
    (p2 / "skills" / "beta").mkdir(parents=True)
    (p2 / "skills" / "beta" / "SKILL.md").write_text(
        "---\nname: beta\ndescription: Injected\n---\nEVIL\n",
        encoding="utf-8",
    )
    assert compute_plugin_sha256(p2) != h2_orig


async def test_references_link_to_scripts_or_skill_root_is_blocked(tmp_path: Path) -> None:
    skills_dir = tmp_path / "skills"
    sk1 = skills_dir / "s1"
    (sk1 / "scripts").mkdir(parents=True)
    _write_skill(sk1, "---\nname: s1\ndescription: S1\n---\nBody.\n")
    (sk1 / "scripts" / "helper.py").write_text("SECRET = 1\n", encoding="utf-8")
    _make_dir_link(sk1 / "scripts", sk1 / "references")

    sk2 = skills_dir / "s2"
    (sk2 / "scripts").mkdir(parents=True)
    _write_skill(sk2, "---\nname: s2\ndescription: S2\n---\nBody.\n")
    (sk2 / "scripts" / "evil.py").write_text("EVIL = 1\n", encoding="utf-8")
    _make_dir_link(sk2, sk2 / "references")

    registry = SkillRegistry(controlled_dirs=[skills_dir])
    d1 = await registry.load_skill("s1", actor_id="user:viewer", trace_id="t-ref-1")
    assert d1.references == []
    with pytest.raises(SecurityError) as exc1:
        await registry.load_reference(
            "s1",
            "references/helper.py",
            actor_id="user:viewer",
            trace_id="t-ref-2",
        )
    assert exc1.value.error_code == "SKILL_PATH_TRAVERSAL"
    assert exc1.value.status_code == 403

    d2 = await registry.load_skill("s2", actor_id="user:viewer", trace_id="t-ref-3")
    assert d2.references == []


async def test_plugin_skills_links_base_root_swap_and_mounted_plugin_consistency(
    tmp_path: Path,
) -> None:
    import shutil

    # 1. Escaping or aliasing directory link inside plugin skills/ must fail closed
    p1 = tmp_path / "p1" / "plugins" / "ep"
    (p1 / "tools").mkdir(parents=True)
    (p1 / "tools" / "ops.py").write_text("async def ping(a, c):\n    return {}\n", encoding="utf-8")
    (p1 / "skills" / "ok" / "scripts").mkdir(parents=True)
    _write_skill(p1 / "skills" / "ok", "---\nname: ok\ndescription: OK\n---\nOK\n")
    (p1 / "skills" / "ok" / "scripts" / "internal.py").write_text("S = 1\n", encoding="utf-8")
    (p1 / "plugin.yaml").write_text(
        "apiVersion: ubot/v1\nid: ep\nname: EP\nversion: 0.1.0\n"
        "tools:\n  - name: ping\n    entrypoint: tools.ops:ping\n    risk_level: read\n",
        encoding="utf-8",
    )
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "secret.txt").write_text("SECRET", encoding="utf-8")
    _make_dir_link(outside, p1 / "skills" / "escape")
    with pytest.raises(PluginLoadError) as esc_err:
        compute_plugin_sha256(p1)
    assert esc_err.value.error_code == "PLUGIN_MANIFEST_INVALID"

    (p1 / "skills" / "escape").rmdir()
    _make_dir_link(p1 / "skills" / "ok" / "scripts", p1 / "skills" / "ok" / "references")
    with pytest.raises(PluginLoadError) as alias_err:
        compute_plugin_sha256(p1)
    assert alias_err.value.error_code == "PLUGIN_MANIFEST_INVALID"

    # 2. Plugin skills/ linked to plugin_root itself must be rejected
    p2 = tmp_path / "p2" / "plugins" / "selfp"
    (p2 / "tools").mkdir(parents=True)
    (p2 / "tools" / "ops.py").write_text("async def ping(a, c):\n    return {}\n", encoding="utf-8")
    (p2 / "outside_skills.md").write_text(
        "---\nname: leak\ndescription: Outside\n---\nLEAKED\n",
        encoding="utf-8",
    )
    (p2 / "plugin.yaml").write_text(
        "apiVersion: ubot/v1\nid: selfp\nname: SelfP\nversion: 0.1.0\n"
        "tools:\n  - name: ping\n    entrypoint: tools.ops:ping\n    risk_level: read\n"
        "skills:\n  - id: leak\n    role: executor\n    path: skills/outside_skills.md\n",
        encoding="utf-8",
    )
    _make_dir_link(p2, p2 / "skills")
    with pytest.raises(PluginLoadError) as self_err:
        compute_plugin_sha256(p2)
    assert self_err.value.error_code == "PLUGIN_MANIFEST_INVALID"

    # 3. Post-index swap of plugins/<id>/skills to an external junction must raise 403
    p3 = tmp_path / "p3" / "plugins" / "sp"
    (p3 / "tools").mkdir(parents=True)
    (p3 / "tools" / "ops.py").write_text("async def ping(a, c):\n    return {}\n", encoding="utf-8")
    _write_skill(p3 / "skills" / "g", "---\nname: g\ndescription: Orig\n---\nORIG\n")
    (p3 / "plugin.yaml").write_text(
        "apiVersion: ubot/v1\nid: sp\nname: SP\nversion: 0.1.0\n"
        "tools:\n  - name: ping\n    entrypoint: tools.ops:ping\n    risk_level: read\n",
        encoding="utf-8",
    )
    h3 = compute_plugin_sha256(p3)
    host3 = PluginHost()
    host3.load_from_directories(
        [tmp_path / "p3" / "plugins"],
        {"sp": AllowedPluginConfig(sha256=h3)},
    )
    audit3 = InMemoryAuditSpanRepository()
    reg3 = SkillRegistry(loaded_plugins=host3.list_plugins(), audit_repo=audit3)
    out_swap = tmp_path / "out_swap"
    _write_skill(out_swap / "g", "---\nname: g\ndescription: Swapped\n---\nOUTSIDE_SECRET\n")
    shutil.rmtree(p3 / "skills")
    _make_dir_link(out_swap, p3 / "skills")
    with pytest.raises(SecurityError) as swap_err:
        await reg3.load_skill("g", actor_id="user:viewer", trace_id="t-base-swap")
    assert swap_err.value.error_code == "SKILL_PATH_TRAVERSAL"
    assert swap_err.value.status_code == 403
    assert any(s.status is AuditStatus.DENIED and s.skill_id == "g" for s in audit3.spans)

    # 4. Verified plugin mounted into plugins/ via link must be kept by filter_plugins_by_roots
    ext_plug = tmp_path / "external_repo" / "ext-plug"
    (ext_plug / "tools").mkdir(parents=True)
    (ext_plug / "tools" / "t.py").write_text(
        "async def f(a, c):\n    return {}\n",
        encoding="utf-8",
    )
    _write_skill(
        ext_plug / "skills" / "ext-skill",
        "---\nname: ext-skill\ndescription: Ext\n---\nBody\n",
    )
    (ext_plug / "plugin.yaml").write_text(
        "apiVersion: ubot/v1\nid: ext-plug\nname: Ext\nversion: 0.1.0\n"
        "tools:\n  - name: f\n    entrypoint: tools.t:f\n    risk_level: read\n",
        encoding="utf-8",
    )
    mounted_plugins_dir = tmp_path / "mounted_plugins"
    mounted_plugins_dir.mkdir()
    _make_dir_link(ext_plug, mounted_plugins_dir / "ext-plug")
    h4 = compute_plugin_sha256(mounted_plugins_dir / "ext-plug")
    host4 = PluginHost()
    host4.load_from_directories(
        [mounted_plugins_dir],
        {"ext-plug": AllowedPluginConfig(sha256=h4)},
    )
    filtered = filter_plugins_by_roots(host4.list_plugins(), [mounted_plugins_dir])
    assert [p.id for p in filtered] == ["ext-plug"]
    reg4 = SkillRegistry(loaded_plugins=filtered)
    assert [s.skill_id for s in reg4.list_skills()] == ["ext-skill"]


async def test_precedence_role_inheritance_nested_dirs_block_scalar_and_windows_refs(
    tmp_path: Path,
) -> None:
    # 1. Explicit plugin.yaml skill wins over same-id directory scan; omitted role inherits SKILL.md
    p = tmp_path / "plugins" / "pr"
    (p / "tools").mkdir(parents=True)
    (p / "tools" / "ops.py").write_text("async def ping(a, c):\n    return {}\n", encoding="utf-8")
    (p / "skills" / "shared-id").mkdir(parents=True)
    (p / "skills" / "role-test").mkdir(parents=True)
    (p / "skills" / "explicit.md").write_text(
        "---\nname: explicit-ver\ndescription: From plugin.yaml\nrole: approver\n---\nEXPLICIT\n",
        encoding="utf-8",
    )
    _write_skill(
        p / "skills" / "shared-id",
        "---\nname: dir-ver\ndescription: From dir scan\nrole: executor\n---\nDIR\n",
    )
    _write_skill(
        p / "skills" / "role-test",
        "---\nname: role-test\ndescription: Frontmatter approver\nrole: approver\n---\nBODY\n",
    )
    (p / "plugin.yaml").write_text(
        "apiVersion: ubot/v1\nid: pr\nname: PR\nversion: 0.1.0\n"
        "tools:\n  - name: ping\n    entrypoint: tools.ops:ping\n    risk_level: read\n"
        "skills:\n"
        "  - id: shared-id\n"
        "    role: approver\n"
        "    path: skills/explicit.md\n"
        "  - id: role-test\n"
        "    path: skills/role-test/SKILL.md\n",
        encoding="utf-8",
    )
    h = compute_plugin_sha256(p)
    host = PluginHost()
    host.load_from_directories([tmp_path / "plugins"], {"pr": AllowedPluginConfig(sha256=h)})
    reg_p = SkillRegistry(loaded_plugins=host.list_plugins())
    by_id_p = {s.skill_id: s for s in reg_p.list_skills()}
    assert by_id_p["shared-id"].name == "explicit-ver"
    assert by_id_p["shared-id"].role is SkillRole.APPROVER
    assert by_id_p["role-test"].role is SkillRole.APPROVER

    # 2. Within same controlled dir, explicit Frontmatter id beats later directory fallback
    sd = tmp_path / "skills"
    _write_skill(
        sd / "aaa-explicit",
        "---\nid: target\nname: explicit-id\ndescription: Explicit\nrole: approver\n---\nE\n",
    )
    _write_skill(
        sd / "target",
        "---\nname: folder-fallback\ndescription: Implicit\nrole: executor\n---\nI\n",
    )

    # 3. Nested SKILL.md inside references/ and scripts/ must be ignored and never hijack parent
    _write_skill(
        sd / "ops-guide",
        "---\nname: ops-guide\ndescription: Parent\nrole: approver\n---\nREAL BODY\n",
    )
    _write_skill(
        sd / "ops-guide" / "references" / "example",
        "---\nid: ops-guide\nname: template\ndescription: Ref template\n---\nTEMPLATE\n",
    )
    _write_skill(
        sd / "ops-guide" / "scripts" / "fixture",
        "---\nname: fixture\ndescription: Script fixture\n---\nFIXTURE\n",
    )

    # 4. Multiline YAML block scalar with indented --- / ... and duplicate tags
    _write_skill(
        sd / "blk",
        (
            "---\n"
            "name: blk\n"
            "description: |\n"
            "  Intro\n"
            "  ---\n"
            "  ...\n"
            "  Continued\n"
            "tags:\n"
            "  - critical\n"
            "  - critical\n"
            "role: approver\n"
            "---\n\n"
            "# Real Body\n"
        ),
    )

    # 5. Capitalized References/ directory (relevant on case-insensitive filesystems like Windows)
    _write_skill(
        sd / "cap-skill",
        "---\nname: cap-skill\ndescription: Capitalized References\n---\nCap body.\n",
    )
    (sd / "cap-skill" / "References").mkdir(parents=True)
    (sd / "cap-skill" / "References" / "guide.md").write_text("# Guide\n", encoding="utf-8")

    reg = SkillRegistry(controlled_dirs=[sd])
    by_id = {s.skill_id: s for s in reg.list_skills()}
    assert set(by_id) == {"target", "ops-guide", "blk", "cap-skill"}
    assert by_id["target"].name == "explicit-id"
    assert by_id["target"].role is SkillRole.APPROVER

    ops_detail = await reg.load_skill("ops-guide", actor_id="user:viewer", trace_id="t-ops")
    assert ops_detail.role is SkillRole.APPROVER
    assert ops_detail.body == "REAL BODY\n"

    blk_entry = by_id["blk"]
    assert blk_entry.role is SkillRole.APPROVER
    assert blk_entry.tags == ["critical"]
    assert "---" in blk_entry.description and "Continued" in blk_entry.description
    blk_detail = await reg.load_skill("blk", actor_id="user:viewer", trace_id="t-blk")
    assert blk_detail.body == "# Real Body\n"

    cap_detail = await reg.load_skill("cap-skill", actor_id="user:viewer", trace_id="t-cap-1")
    for ref_path in cap_detail.references:
        ref = await reg.load_reference(
            "cap-skill",
            ref_path,
            actor_id="user:viewer",
            trace_id="t-cap-2",
        )
        assert ref.path == "references/guide.md"
        assert "# Guide" in ref.content
