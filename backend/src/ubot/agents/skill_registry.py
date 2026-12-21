from __future__ import annotations

import asyncio
import logging
import os
import re
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path, PureWindowsPath
from typing import Any
from uuid import uuid4

import yaml
from pydantic import BaseModel, Field

from ubot.control.errors import SecurityError
from ubot.control.models import AuditPlane, AuditSpan, AuditStatus
from ubot.db.repositories import AuditSpanRepository
from ubot.execution.plugin_host import LoadedPlugin

logger = logging.getLogger(__name__)

_MAX_FRONTMATTER_BYTES = 64 * 1024
_MAX_FRONTMATTER_LINES = 500
_SKILL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


class SkillRole(StrEnum):
    EXECUTOR = "executor"
    APPROVER = "approver"
    VERIFIER = "verifier"


class SkillSource(StrEnum):
    PROJECT = "project"
    PLUGIN = "plugin"
    USER_HOME = "user_home"


class SkillIndexEntry(BaseModel):
    """Lightweight Frontmatter-only index entry (never contains Skill body)."""

    skill_id: str
    name: str
    description: str
    tags: list[str] = Field(default_factory=list)
    role: SkillRole = SkillRole.EXECUTOR
    source: SkillSource
    plugin_id: str | None = None


class SkillDetail(SkillIndexEntry):
    """On-demand full Skill body loaded from disk after boundary verification."""

    body: str
    references: list[str] = Field(default_factory=list)
    trace_id: str


class SkillReference(BaseModel):
    """On-demand attached reference document content."""

    skill_id: str
    path: str
    content: str
    trace_id: str


@dataclass(frozen=True)
class _RegisteredSkill:
    entry: SkillIndexEntry
    root_dir: Path
    skill_file: Path


@dataclass(frozen=True)
class _ParsedFrontmatter:
    skill_id: str | None
    name: str
    description: str
    tags: list[str]
    role: SkillRole | None


def _sanitize_for_audit(raw: str) -> str:
    return raw.replace("\x00", "\\x00")[:256]


def _is_valid_skill_id(skill_id: str) -> bool:
    if not skill_id or ".." in skill_id or "/" in skill_id or "\\" in skill_id:
        return False
    return _SKILL_ID_RE.fullmatch(skill_id) is not None


def _resolve_safely_within(root_real: Path, candidate: Path) -> Path | None:
    """Resolve symlinks and verify candidate stays inside root_real."""
    try:
        resolved = candidate.resolve(strict=False)
    except OSError:
        return None
    if not resolved.is_relative_to(root_real):
        return None
    return resolved


def _parse_frontmatter_only(skill_file: Path) -> _ParsedFrontmatter:
    """Stream-read only the YAML Frontmatter block without loading the Markdown body."""
    frontmatter_lines: list[str] = []
    total_bytes = 0
    closed = False

    with skill_file.open("r", encoding="utf-8") as fh:
        first_line = fh.readline()
        if not first_line:
            raise ValueError("Empty SKILL.md file")
        first_stripped = first_line.lstrip("\ufeff").strip()
        if first_stripped != "---":
            raise ValueError("Missing YAML frontmatter opening delimiter '---'")

        for line_no in range(1, _MAX_FRONTMATTER_LINES + 1):
            line = fh.readline()
            if not line:
                break
            total_bytes += len(line.encode("utf-8"))
            if total_bytes > _MAX_FRONTMATTER_BYTES:
                raise ValueError("YAML frontmatter exceeds size limit")
            stripped = line.strip()
            if stripped in {"---", "..."}:
                closed = True
                break
            frontmatter_lines.append(line)
            if line_no == _MAX_FRONTMATTER_LINES:
                raise ValueError("YAML frontmatter exceeds line limit")

    if not closed:
        raise ValueError("Unterminated YAML frontmatter block")

    raw = yaml.safe_load("".join(frontmatter_lines))
    if not isinstance(raw, dict):
        raise ValueError("YAML frontmatter must be a mapping")

    raw_name = raw.get("name")
    raw_desc = raw.get("description")
    if not isinstance(raw_name, str) or not raw_name.strip():
        raise ValueError("SKILL.md frontmatter requires a non-empty 'name'")
    if not isinstance(raw_desc, str) or not raw_desc.strip():
        raise ValueError("SKILL.md frontmatter requires a non-empty 'description'")

    raw_tags = raw.get("tags")
    if raw_tags is None:
        tags: list[str] = []
    elif isinstance(raw_tags, list) and all(isinstance(t, str) for t in raw_tags):
        tags = [t.strip() for t in raw_tags if t.strip()]
    else:
        raise ValueError("SKILL.md frontmatter 'tags' must be a list of strings")

    raw_role = raw.get("role")
    role: SkillRole | None = None
    if raw_role is not None:
        if not isinstance(raw_role, str):
            raise ValueError("SKILL.md frontmatter 'role' must be a string")
        try:
            role = SkillRole(raw_role.strip())
        except ValueError as exc:
            raise ValueError(f"Unsupported skill role: {raw_role!r}") from exc

    raw_id = raw.get("id")
    explicit_id: str | None = None
    if raw_id is not None:
        if not isinstance(raw_id, str) or not raw_id.strip():
            raise ValueError("SKILL.md frontmatter 'id' must be a non-empty string")
        explicit_id = raw_id.strip()

    return _ParsedFrontmatter(
        skill_id=explicit_id,
        name=raw_name.strip(),
        description=raw_desc.strip(),
        tags=tags,
        role=role,
    )


def _strip_frontmatter(raw_text: str) -> str:
    text = raw_text.lstrip("\ufeff")
    lines = text.splitlines(keepends=True)
    if not lines or lines[0].strip() != "---":
        return text
    for idx in range(1, len(lines)):
        if lines[idx].strip() in {"---", "..."}:
            return "".join(lines[idx + 1 :]).lstrip("\r\n")
    return text


def _parse_safe_relative_parts(relative_path: str) -> list[str] | None:
    """Validate relative reference path syntax and return normalized segments, or None if unsafe."""
    if not relative_path or not relative_path.strip():
        return None
    if "\x00" in relative_path:
        return None
    if relative_path.startswith(("/", "\\")):
        return None
    win_path = PureWindowsPath(relative_path)
    if win_path.drive or win_path.is_absolute():
        return None

    normalized = relative_path.replace("\\", "/")
    raw_parts = normalized.split("/")
    parts: list[str] = []
    for part in raw_parts:
        if part in {"", ".", ".."}:
            return None
        if ":" in part:
            return None
        parts.append(part)
    return parts or None


def _is_link_or_junction(path: Path) -> bool:
    if path.is_symlink():
        return True
    is_junction = getattr(path, "is_junction", None)
    return bool(is_junction()) if callable(is_junction) else False


def _iter_safe_files(start_dir: Path, boundary_real: Path) -> Iterator[Path]:
    """Walk start_dir without descending into symlinks/junctions escaping boundary_real."""
    for current_root, dirnames, filenames in os.walk(start_dir, followlinks=False):
        root_path = Path(current_root)
        safe_dirs: list[str] = []
        for dirname in sorted(dirnames):
            subdir = root_path / dirname
            if _is_link_or_junction(subdir):
                resolved_sub = _resolve_safely_within(boundary_real, subdir)
                if resolved_sub is None or resolved_sub == boundary_real:
                    continue
            safe_dirs.append(dirname)
        dirnames[:] = safe_dirs
        for filename in sorted(filenames):
            yield root_path / filename


def _list_safe_references_sync(root_real: Path) -> list[str]:
    refs_dir = root_real / "references"
    resolved_refs_dir = _resolve_safely_within(root_real, refs_dir)
    if resolved_refs_dir is None or not resolved_refs_dir.is_dir():
        return []

    found: list[str] = []
    for candidate in _iter_safe_files(resolved_refs_dir, root_real):
        real_candidate = _resolve_safely_within(root_real, candidate)
        if real_candidate is None or real_candidate == root_real:
            continue
        if not real_candidate.is_file():
            continue
        found.append(real_candidate.relative_to(root_real).as_posix())
    return sorted(set(found))


def _read_skill_body_sync(record: _RegisteredSkill) -> tuple[str, list[str]]:
    root_real = record.root_dir.resolve(strict=True)
    file_real = _resolve_safely_within(root_real, record.skill_file)
    if file_real is None or file_real == root_real:
        raise SecurityError(
            "SKILL_PATH_TRAVERSAL",
            f"Skill '{record.entry.skill_id}' file escapes its root directory",
            status_code=403,
        )
    if not file_real.is_file():
        raise SecurityError(
            "SKILL_NOT_FOUND",
            f"Skill '{record.entry.skill_id}' file no longer exists",
            status_code=404,
        )
    raw_text = file_real.read_text(encoding="utf-8")
    body = _strip_frontmatter(raw_text)
    references = _list_safe_references_sync(root_real)
    return body, references


def _read_reference_sync(record: _RegisteredSkill, relative_path: str) -> tuple[str, str]:
    parts = _parse_safe_relative_parts(relative_path)
    if parts is None:
        raise SecurityError(
            "SKILL_PATH_TRAVERSAL",
            f"Reference path '{relative_path}' is outside skill root directory",
            status_code=403,
        )

    root_real = record.root_dir.resolve(strict=True)
    candidate = root_real.joinpath(*parts)
    real_target = _resolve_safely_within(root_real, candidate)
    if real_target is None or real_target == root_real:
        raise SecurityError(
            "SKILL_PATH_TRAVERSAL",
            f"Reference path '{relative_path}' escapes skill root directory",
            status_code=403,
        )
    if not real_target.is_file():
        raise SecurityError(
            "SKILL_REFERENCE_NOT_FOUND",
            f"Reference '{relative_path}' not found in skill '{record.entry.skill_id}'",
            status_code=404,
        )
    content = real_target.read_text(encoding="utf-8")
    normalized_rel = real_target.relative_to(root_real).as_posix()
    return normalized_rel, content


class SkillRegistry:
    """Progressive-disclosure Skill loader for Decision Plane.

    Indexes only YAML Frontmatter on startup from controlled directories (and optionally
    user home skills when explicitly enabled for local development). Loads full Markdown
    bodies and attached reference documents strictly on demand with realpath boundary
    enforcement and AuditSpan recording. Never executes attached scripts.
    """

    def __init__(
        self,
        *,
        controlled_dirs: Sequence[Path] = (),
        loaded_plugins: Sequence[LoadedPlugin] = (),
        enable_user_home_skills: bool = False,
        user_home_skills_dir: Path | None = None,
        audit_repo: AuditSpanRepository | None = None,
    ) -> None:
        self._controlled_dirs = [Path(d) for d in controlled_dirs]
        self._loaded_plugins = list(loaded_plugins)
        self._enable_user_home_skills = enable_user_home_skills
        self._user_home_skills_dir = (
            Path(user_home_skills_dir)
            if user_home_skills_dir is not None
            else Path.home() / ".agents" / "skills"
        )
        self._audit_repo = audit_repo
        self._skills: dict[str, _RegisteredSkill] = {}
        self.refresh_index()

    def refresh_index(self) -> None:
        """Scan configured sources in precedence order: user_home < plugin < project."""
        indexed: dict[str, _RegisteredSkill] = {}

        if self._enable_user_home_skills:
            self._scan_directory(
                self._user_home_skills_dir,
                source=SkillSource.USER_HOME,
                plugin_id=None,
                target=indexed,
            )

        for plugin in self._loaded_plugins:
            if not plugin.verified or plugin.root_dir is None:
                continue
            self._scan_plugin(plugin, target=indexed)

        for base_dir in self._controlled_dirs:
            self._scan_directory(
                base_dir,
                source=SkillSource.PROJECT,
                plugin_id=None,
                target=indexed,
            )

        self._skills = indexed

    def _scan_plugin(
        self,
        plugin: LoadedPlugin,
        *,
        target: dict[str, _RegisteredSkill],
    ) -> None:
        assert plugin.root_dir is not None
        plugin_root_real = plugin.root_dir.resolve(strict=False)
        if not plugin_root_real.is_dir():
            return

        # 1. Directory scan under plugins/<id>/skills/**/SKILL.md
        plugin_skills_dir = plugin_root_real / "skills"
        if _resolve_safely_within(plugin_root_real, plugin_skills_dir) is not None:
            self._scan_directory(
                plugin_skills_dir,
                source=SkillSource.PLUGIN,
                plugin_id=plugin.id,
                target=target,
            )

        # 2. Explicit skills[] declarations in plugin.yaml
        for spec in plugin.skills:
            parts = _parse_safe_relative_parts(spec.path)
            if parts is None:
                logger.warning(
                    "Skipping plugin '%s' skill '%s': unsafe path '%s'",
                    plugin.id,
                    spec.id,
                    spec.path,
                )
                continue
            candidate = plugin_root_real.joinpath(*parts)
            file_real = _resolve_safely_within(plugin_root_real, candidate)
            if file_real is None or not file_real.is_file():
                logger.warning(
                    "Skipping plugin '%s' skill '%s': missing or escaping path '%s'",
                    plugin.id,
                    spec.id,
                    spec.path,
                )
                continue
            self._index_single_file(
                file_real,
                skill_root=file_real.parent,
                source=SkillSource.PLUGIN,
                plugin_id=plugin.id,
                fallback_id=spec.id,
                forced_id=spec.id,
                default_role=SkillRole(spec.role),
                target=target,
            )

    def _scan_directory(
        self,
        base_dir: Path,
        *,
        source: SkillSource,
        plugin_id: str | None,
        target: dict[str, _RegisteredSkill],
    ) -> None:
        if not base_dir.is_dir():
            return
        base_real = base_dir.resolve(strict=True)
        for skill_file in _iter_safe_files(base_real, base_real):
            if skill_file.name != "SKILL.md":
                continue
            file_real = _resolve_safely_within(base_real, skill_file)
            if file_real is None or not file_real.is_file():
                logger.warning("Skipping escaping SKILL.md symlink: %s", skill_file)
                continue
            skill_root = skill_file.parent.resolve(strict=True)
            if not skill_root.is_relative_to(base_real):
                logger.warning("Skipping escaping skill directory: %s", skill_file.parent)
                continue
            if not file_real.is_relative_to(skill_root):
                logger.warning("Skipping SKILL.md escaping its skill root: %s", skill_file)
                continue

            rel_parent = skill_root.relative_to(base_real)
            if rel_parent == Path("."):
                fallback_id = skill_root.name
            elif len(rel_parent.parts) == 1:
                fallback_id = rel_parent.parts[0]
            else:
                fallback_id = "--".join(rel_parent.parts)

            self._index_single_file(
                file_real,
                skill_root=skill_root,
                source=source,
                plugin_id=plugin_id,
                fallback_id=fallback_id,
                forced_id=None,
                default_role=SkillRole.EXECUTOR,
                target=target,
            )

    def _index_single_file(
        self,
        skill_file: Path,
        *,
        skill_root: Path,
        source: SkillSource,
        plugin_id: str | None,
        fallback_id: str,
        forced_id: str | None,
        default_role: SkillRole,
        target: dict[str, _RegisteredSkill],
    ) -> None:
        try:
            parsed = _parse_frontmatter_only(skill_file)
        except (OSError, ValueError, yaml.YAMLError, UnicodeDecodeError) as exc:
            logger.warning("Skipping invalid SKILL.md at %s: %s", skill_file, exc)
            return

        skill_id = forced_id or parsed.skill_id or fallback_id
        if not _is_valid_skill_id(skill_id):
            logger.warning("Skipping skill with unsafe skill_id '%s' at %s", skill_id, skill_file)
            return

        entry = SkillIndexEntry(
            skill_id=skill_id,
            name=parsed.name,
            description=parsed.description,
            tags=parsed.tags,
            role=parsed.role if parsed.role is not None else default_role,
            source=source,
            plugin_id=plugin_id,
        )
        target[skill_id] = _RegisteredSkill(
            entry=entry,
            root_dir=skill_root,
            skill_file=skill_file,
        )

    def list_skills(self, *, role: SkillRole | None = None) -> list[SkillIndexEntry]:
        """Return Frontmatter-only index entries sorted by skill_id."""
        entries = [rec.entry for rec in self._skills.values()]
        if role is not None:
            entries = [e for e in entries if e.role is role]
        return sorted(entries, key=lambda item: item.skill_id)

    def get_index_entry(self, skill_id: str) -> SkillIndexEntry | None:
        record = self._skills.get(skill_id)
        return record.entry if record is not None else None

    async def _record_audit(
        self,
        *,
        trace_id: str,
        action: str,
        actor_id: str,
        skill_id: str | None,
        plugin_id: str | None,
        status: AuditStatus,
        payload_json: dict[str, Any],
    ) -> None:
        if self._audit_repo is None:
            return
        await self._audit_repo.append(
            AuditSpan(
                trace_id=trace_id,
                plane=AuditPlane.DECISION,
                action=action,
                actor_id=actor_id,
                plugin_id=plugin_id,
                skill_id=skill_id,
                status=status,
                payload_json=payload_json,
            )
        )

    async def _require_record(
        self,
        skill_id: str,
        *,
        action: str,
        actor_id: str,
        trace_id: str,
    ) -> _RegisteredSkill:
        if not _is_valid_skill_id(skill_id):
            await self._record_audit(
                trace_id=trace_id,
                action=action,
                actor_id=actor_id,
                skill_id=None,
                plugin_id=None,
                status=AuditStatus.DENIED,
                payload_json={
                    "error_code": "SKILL_PATH_TRAVERSAL",
                    "requested_skill_id": _sanitize_for_audit(skill_id),
                },
            )
            raise SecurityError(
                "SKILL_PATH_TRAVERSAL",
                "Invalid skill_id containing disallowed path characters",
                status_code=403,
                trace_id=trace_id,
            )

        record = self._skills.get(skill_id)
        if record is None:
            raise SecurityError(
                "SKILL_NOT_FOUND",
                f"Skill '{skill_id}' not found",
                status_code=404,
                trace_id=trace_id,
            )
        return record

    async def load_skill(
        self,
        skill_id: str,
        *,
        actor_id: str,
        trace_id: str | None = None,
    ) -> SkillDetail:
        """Load full Skill Markdown body on demand and record AuditSpan with skill_id."""
        resolved_trace_id = trace_id or str(uuid4())
        record = await self._require_record(
            skill_id,
            action="skill.load",
            actor_id=actor_id,
            trace_id=resolved_trace_id,
        )
        try:
            body, references = await asyncio.to_thread(_read_skill_body_sync, record)
        except SecurityError as exc:
            if exc.error_code == "SKILL_PATH_TRAVERSAL":
                await self._record_audit(
                    trace_id=resolved_trace_id,
                    action="skill.load",
                    actor_id=actor_id,
                    skill_id=record.entry.skill_id,
                    plugin_id=record.entry.plugin_id,
                    status=AuditStatus.DENIED,
                    payload_json={"error_code": exc.error_code},
                )
            raise SecurityError(
                exc.error_code,
                exc.message,
                status_code=exc.status_code,
                trace_id=resolved_trace_id,
            ) from None

        await self._record_audit(
            trace_id=resolved_trace_id,
            action="skill.load",
            actor_id=actor_id,
            skill_id=record.entry.skill_id,
            plugin_id=record.entry.plugin_id,
            status=AuditStatus.COMPLETED,
            payload_json={
                "source": record.entry.source.value,
                "role": record.entry.role.value,
                "body_bytes": len(body.encode("utf-8")),
                "reference_count": len(references),
            },
        )
        return SkillDetail(
            **record.entry.model_dump(),
            body=body,
            references=references,
            trace_id=resolved_trace_id,
        )

    async def load_reference(
        self,
        skill_id: str,
        relative_path: str,
        *,
        actor_id: str,
        trace_id: str | None = None,
    ) -> SkillReference:
        """Load an attached reference document inside skill_root with realpath verification."""
        resolved_trace_id = trace_id or str(uuid4())
        record = await self._require_record(
            skill_id,
            action="skill.load_reference",
            actor_id=actor_id,
            trace_id=resolved_trace_id,
        )
        try:
            normalized_path, content = await asyncio.to_thread(
                _read_reference_sync,
                record,
                relative_path,
            )
        except SecurityError as exc:
            if exc.error_code == "SKILL_PATH_TRAVERSAL":
                await self._record_audit(
                    trace_id=resolved_trace_id,
                    action="skill.load_reference",
                    actor_id=actor_id,
                    skill_id=record.entry.skill_id,
                    plugin_id=record.entry.plugin_id,
                    status=AuditStatus.DENIED,
                    payload_json={
                        "error_code": exc.error_code,
                        "requested_path": _sanitize_for_audit(relative_path),
                    },
                )
            raise SecurityError(
                exc.error_code,
                exc.message,
                status_code=exc.status_code,
                trace_id=resolved_trace_id,
            ) from None

        await self._record_audit(
            trace_id=resolved_trace_id,
            action="skill.load_reference",
            actor_id=actor_id,
            skill_id=record.entry.skill_id,
            plugin_id=record.entry.plugin_id,
            status=AuditStatus.COMPLETED,
            payload_json={
                "source": record.entry.source.value,
                "reference_path": normalized_path,
                "content_bytes": len(content.encode("utf-8")),
            },
        )
        return SkillReference(
            skill_id=record.entry.skill_id,
            path=normalized_path,
            content=content,
            trace_id=resolved_trace_id,
        )
