from __future__ import annotations

import asyncio
import logging
import os
import re
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path, PureWindowsPath
from typing import Any, TypeVar
from uuid import uuid4

import yaml
from pydantic import BaseModel, Field

from ubot.control.errors import SecurityError
from ubot.control.models import (
    AuditPlane,
    AuditSpan,
    AuditStatus,
)
from ubot.control.models import SkillRole as SkillRole
from ubot.db.repositories import AuditSpanRepository
from ubot.execution.plugin_host import LoadedPlugin, PluginSkillSpec

logger = logging.getLogger(__name__)

_MAX_FRONTMATTER_BYTES = 64 * 1024
_MAX_FRONTMATTER_LINES = 500
_MAX_WALK_DEPTH = 16
_SKILL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_T = TypeVar("_T")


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
    base_root: Path
    root_dir: Path
    skill_file: Path
    allow_references: bool


@dataclass(frozen=True)
class _ParsedFrontmatter:
    skill_id: str | None
    name: str
    description: str
    tags: list[str]
    role: SkillRole | None


def _sanitize_for_audit(raw: str) -> str:
    return raw.replace("\x00", "\\x00")[:256]


def is_valid_skill_id(skill_id: str) -> bool:
    if not skill_id or ".." in skill_id or "/" in skill_id or "\\" in skill_id:
        return False
    return _SKILL_ID_RE.fullmatch(skill_id) is not None


_is_valid_skill_id = is_valid_skill_id

_SOURCE_PRIORITY: dict[SkillSource, int] = {
    SkillSource.USER_HOME: 0,
    SkillSource.PLUGIN: 1,
    SkillSource.PROJECT: 2,
}


def _is_frontmatter_opening_line(line: str) -> bool:
    return line.lstrip("\ufeff").rstrip(" \t\r\n") == "---"


def _is_frontmatter_closing_line(line: str) -> bool:
    return line.rstrip(" \t\r\n") in {"---", "..."}


def _resolve_safely_within(root_real: Path, candidate: Path) -> Path | None:
    """Resolve symlinks/junctions and verify candidate stays inside root_real."""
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
    remaining_bytes = _MAX_FRONTMATTER_BYTES
    closed = False

    with skill_file.open("r", encoding="utf-8") as fh:
        first_line = fh.readline(remaining_bytes + 1)
        if not first_line:
            raise ValueError("Empty SKILL.md file")
        first_bytes = len(first_line.encode("utf-8"))
        if first_bytes > remaining_bytes:
            raise ValueError("YAML frontmatter exceeds size limit")
        remaining_bytes -= first_bytes
        if not _is_frontmatter_opening_line(first_line):
            raise ValueError("Missing YAML frontmatter opening delimiter '---'")

        for line_no in range(1, _MAX_FRONTMATTER_LINES + 1):
            line = fh.readline(remaining_bytes + 1)
            if not line:
                break
            line_bytes = len(line.encode("utf-8"))
            if line_bytes > remaining_bytes:
                raise ValueError("YAML frontmatter exceeds size limit")
            remaining_bytes -= line_bytes
            if _is_frontmatter_closing_line(line):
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
        tags = list(dict.fromkeys(t.strip() for t in raw_tags if t.strip()))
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
    if not lines or not _is_frontmatter_opening_line(lines[0]):
        return text
    for idx in range(1, len(lines)):
        if _is_frontmatter_closing_line(lines[idx]):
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


def _iter_safe_files(
    start_dir: Path,
    boundary_real: Path,
    *,
    stop_on_skill_root: bool = False,
    skip_plugin_dirs: bool = False,
) -> Iterator[Path]:
    """Walk start_dir safely across Python 3.11+ without escaping symlinks/junctions or cycles."""
    start_real = _resolve_safely_within(boundary_real, start_dir)
    if start_real is None or not start_real.is_dir():
        return
    visited: set[Path] = {start_real}

    for current_root, dirnames, filenames in os.walk(start_real, followlinks=False):
        root_path = Path(current_root)
        depth = len(root_path.relative_to(start_real).parts)
        if depth >= _MAX_WALK_DEPTH or (
            stop_on_skill_root and root_path != start_real and "SKILL.md" in filenames
        ):
            dirnames[:] = []
        else:
            safe_dirs: list[str] = []
            for dirname in sorted(dirnames):
                if (
                    stop_on_skill_root
                    and "SKILL.md" in filenames
                    and dirname.lower() in {"references", "scripts"}
                ):
                    continue
                subdir = root_path / dirname
                if subdir.is_symlink():
                    continue
                resolved_sub = _resolve_safely_within(boundary_real, subdir)
                if resolved_sub is None or resolved_sub == boundary_real:
                    continue
                if skip_plugin_dirs and (resolved_sub / "plugin.yaml").is_file():
                    continue
                if resolved_sub in visited:
                    continue
                visited.add(resolved_sub)
                safe_dirs.append(dirname)
            dirnames[:] = safe_dirs

        for filename in sorted(filenames):
            yield root_path / filename


def _resolve_verified_skill_root(record: _RegisteredSkill) -> Path:
    """Re-verify pinned base_root -> root_dir containment at read time against swaps."""
    if record.base_root.is_symlink():
        raise SecurityError(
            "SKILL_PATH_TRAVERSAL",
            f"Skill '{record.entry.skill_id}' base directory was replaced with a link",
            status_code=403,
        )
    try:
        base_real = record.base_root.resolve(strict=True)
    except OSError:
        raise SecurityError(
            "SKILL_NOT_FOUND",
            f"Skill '{record.entry.skill_id}' base directory no longer exists",
            status_code=404,
        ) from None
    if base_real != record.base_root:
        raise SecurityError(
            "SKILL_PATH_TRAVERSAL",
            f"Skill '{record.entry.skill_id}' base directory escapes its canonical root",
            status_code=403,
        )

    root_real = _resolve_safely_within(base_real, record.root_dir)
    if root_real is None:
        raise SecurityError(
            "SKILL_PATH_TRAVERSAL",
            f"Skill '{record.entry.skill_id}' directory escapes its controlled root",
            status_code=403,
        )
    if not root_real.is_dir():
        raise SecurityError(
            "SKILL_NOT_FOUND",
            f"Skill '{record.entry.skill_id}' directory no longer exists",
            status_code=404,
        )
    return root_real


def _resolve_verified_references_root(root_real: Path) -> Path | None:
    """Verify references/ resolves strictly to a real child directory named references/."""
    refs_dir = root_real / "references"
    if refs_dir.is_symlink():
        return None
    refs_root = _resolve_safely_within(root_real, refs_dir)
    if refs_root is None or refs_root == root_real:
        return None
    if refs_root.parent != root_real or refs_root.name.lower() != "references":
        return None
    return refs_root


def _read_utf8_text(path: Path, *, missing_code: str, label: str) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        raise SecurityError(
            "SKILL_CONTENT_INVALID",
            f"{label} is not valid UTF-8 text",
            status_code=422,
        ) from None
    except OSError:
        raise SecurityError(
            missing_code,
            f"{label} could not be read",
            status_code=404,
        ) from None


def _list_safe_references_sync(root_real: Path) -> list[str]:
    resolved_refs_dir = _resolve_verified_references_root(root_real)
    if resolved_refs_dir is None or not resolved_refs_dir.is_dir():
        return []

    found: list[str] = []
    for candidate in _iter_safe_files(resolved_refs_dir, resolved_refs_dir):
        real_candidate = _resolve_safely_within(resolved_refs_dir, candidate)
        if real_candidate is None or real_candidate == resolved_refs_dir:
            continue
        if not real_candidate.is_file():
            continue
        found.append(f"references/{real_candidate.relative_to(resolved_refs_dir).as_posix()}")
    return sorted(set(found))


def _read_skill_body_sync(record: _RegisteredSkill) -> tuple[str, list[str]]:
    root_real = _resolve_verified_skill_root(record)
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
    raw_text = _read_utf8_text(
        file_real,
        missing_code="SKILL_NOT_FOUND",
        label=f"Skill '{record.entry.skill_id}'",
    )
    body = _strip_frontmatter(raw_text)
    references = _list_safe_references_sync(root_real) if record.allow_references else []
    return body, references


def _read_reference_sync(record: _RegisteredSkill, relative_path: str) -> tuple[str, str]:
    parts = _parse_safe_relative_parts(relative_path)
    if parts is None:
        raise SecurityError(
            "SKILL_PATH_TRAVERSAL",
            f"Reference path '{relative_path}' is outside skill references/ directory",
            status_code=403,
        )

    if not record.allow_references:
        raise SecurityError(
            "SKILL_PATH_TRAVERSAL",
            f"Skill '{record.entry.skill_id}' does not expose attached references/",
            status_code=403,
        )

    root_real = _resolve_verified_skill_root(record)
    refs_root = _resolve_verified_references_root(root_real)
    if refs_root is None:
        raise SecurityError(
            "SKILL_PATH_TRAVERSAL",
            f"Skill '{record.entry.skill_id}' references directory escapes skill root",
            status_code=403,
        )

    # Reject any path outside references/ (including scripts/, SKILL.md, or sibling files)
    if parts[0] != "references" or len(parts) < 2:
        raise SecurityError(
            "SKILL_PATH_TRAVERSAL",
            f"Reference path '{relative_path}' must reside within references/",
            status_code=403,
        )

    candidate = refs_root.joinpath(*parts[1:])
    real_target = _resolve_safely_within(refs_root, candidate)
    if real_target is None or real_target == refs_root:
        raise SecurityError(
            "SKILL_PATH_TRAVERSAL",
            f"Reference path '{relative_path}' escapes skill references/ directory",
            status_code=403,
        )
    if not real_target.is_file():
        raise SecurityError(
            "SKILL_REFERENCE_NOT_FOUND",
            f"Reference '{relative_path}' not found in skill '{record.entry.skill_id}'",
            status_code=404,
        )
    content = _read_utf8_text(
        real_target,
        missing_code="SKILL_REFERENCE_NOT_FOUND",
        label=f"Reference '{relative_path}'",
    )
    normalized_rel = f"references/{real_target.relative_to(refs_root).as_posix()}"
    return normalized_rel, content


def filter_plugins_by_roots(
    plugins: Sequence[LoadedPlugin],
    allowed_roots: Sequence[Path],
) -> list[LoadedPlugin]:
    """Return verified plugins whose root_dir or discovered_dir resides inside allowed_roots."""
    resolved_roots = [root.resolve() for root in allowed_roots]
    if not resolved_roots:
        return []
    matched: list[LoadedPlugin] = []
    for plugin in plugins:
        if not plugin.verified or plugin.root_dir is None:
            continue
        candidates = [plugin.root_dir.resolve(strict=False)]
        if plugin.discovered_dir is not None:
            candidates.append(plugin.discovered_dir)
        if any(
            candidate.is_relative_to(root)
            for candidate in candidates
            for root in resolved_roots
        ):
            matched.append(plugin)
    return matched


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
        priorities: dict[str, tuple[int, int]] = {}

        if self._enable_user_home_skills:
            self._scan_directory(
                self._user_home_skills_dir,
                source=SkillSource.USER_HOME,
                plugin_id=None,
                target=indexed,
                priorities=priorities,
            )

        for plugin in self._loaded_plugins:
            if not plugin.verified or plugin.root_dir is None:
                continue
            self._scan_plugin(plugin, target=indexed, priorities=priorities)

        for base_dir in self._controlled_dirs:
            self._scan_directory(
                base_dir,
                source=SkillSource.PROJECT,
                plugin_id=None,
                target=indexed,
                priorities=priorities,
            )

        self._skills = indexed

    def _scan_plugin(
        self,
        plugin: LoadedPlugin,
        *,
        target: dict[str, _RegisteredSkill],
        priorities: dict[str, tuple[int, int]],
    ) -> None:
        assert plugin.root_dir is not None
        try:
            plugin_root_real = plugin.root_dir.resolve(strict=True)
        except OSError:
            return
        if not plugin_root_real.is_dir():
            return

        expected_skills_dir = plugin_root_real / "skills"
        if expected_skills_dir.is_symlink():
            return
        plugin_skills_root = _resolve_safely_within(plugin_root_real, expected_skills_dir)
        if (
            plugin_skills_root is None
            or plugin_skills_root != expected_skills_dir
            or not plugin_skills_root.is_dir()
        ):
            return

        # Resolve explicit plugin.yaml skills[] paths first so directory scan skips them
        explicit_files: set[Path] = set()
        resolved_specs: list[tuple[PluginSkillSpec, Path]] = []
        for spec in plugin.skills:
            parts = _parse_safe_relative_parts(spec.path)
            if parts is None or parts[0] != "skills":
                logger.warning(
                    "Skipping plugin '%s' skill '%s': path '%s' must stay inside skills/",
                    plugin.id,
                    spec.id,
                    spec.path,
                )
                continue
            candidate = plugin_root_real.joinpath(*parts)
            file_real = _resolve_safely_within(plugin_skills_root, candidate)
            if file_real is None or not file_real.is_file():
                logger.warning(
                    "Skipping plugin '%s' skill '%s': missing or escaping path '%s'",
                    plugin.id,
                    spec.id,
                    spec.path,
                )
                continue
            explicit_files.add(file_real)
            resolved_specs.append((spec, file_real))

        # Directory scan under plugins/<id>/skills/**/SKILL.md first, then explicit manifest specs
        self._scan_directory(
            plugin_skills_root,
            source=SkillSource.PLUGIN,
            plugin_id=plugin.id,
            target=target,
            priorities=priorities,
            skip_files=explicit_files,
        )

        for spec, file_real in resolved_specs:
            is_dir_skill = file_real.name == "SKILL.md" and file_real.parent != plugin_skills_root
            self._index_single_file(
                file_real,
                base_root=plugin_skills_root,
                skill_root=file_real.parent,
                allow_references=is_dir_skill,
                source=SkillSource.PLUGIN,
                plugin_id=plugin.id,
                fallback_id=spec.id,
                forced_id=spec.id,
                forced_role=spec.role,
                target=target,
                priorities=priorities,
            )

    def _scan_directory(
        self,
        base_dir: Path,
        *,
        source: SkillSource,
        plugin_id: str | None,
        target: dict[str, _RegisteredSkill],
        priorities: dict[str, tuple[int, int]],
        skip_files: set[Path] | None = None,
    ) -> None:
        if not base_dir.is_dir():
            return
        base_real = base_dir.resolve(strict=True)
        for skill_file in _iter_safe_files(
            base_real,
            base_real,
            stop_on_skill_root=True,
            skip_plugin_dirs=source is not SkillSource.PLUGIN,
        ):
            if skill_file.name != "SKILL.md":
                continue
            file_real = _resolve_safely_within(base_real, skill_file)
            if file_real is None or not file_real.is_file():
                logger.warning("Skipping escaping SKILL.md symlink: %s", skill_file)
                continue
            if skip_files and file_real in skip_files:
                continue
            skill_root = _resolve_safely_within(base_real, skill_file.parent)
            if skill_root is None or not skill_root.is_dir():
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
                base_root=base_real,
                skill_root=skill_root,
                allow_references=skill_root != base_real,
                source=source,
                plugin_id=plugin_id,
                fallback_id=fallback_id,
                forced_id=None,
                forced_role=None,
                target=target,
                priorities=priorities,
            )

    def _index_single_file(
        self,
        skill_file: Path,
        *,
        base_root: Path,
        skill_root: Path,
        allow_references: bool,
        source: SkillSource,
        plugin_id: str | None,
        fallback_id: str,
        forced_id: str | None,
        forced_role: SkillRole | None,
        target: dict[str, _RegisteredSkill],
        priorities: dict[str, tuple[int, int]],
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

        id_specificity = 2 if forced_id else (1 if parsed.skill_id else 0)
        priority = (_SOURCE_PRIORITY[source], id_specificity)
        if skill_id in priorities and priority < priorities[skill_id]:
            return

        resolved_role = (
            forced_role
            if forced_role is not None
            else (parsed.role if parsed.role is not None else SkillRole.EXECUTOR)
        )
        entry = SkillIndexEntry(
            skill_id=skill_id,
            name=parsed.name,
            description=parsed.description,
            tags=parsed.tags,
            role=resolved_role,
            source=source,
            plugin_id=plugin_id,
        )
        target[skill_id] = _RegisteredSkill(
            entry=entry,
            base_root=base_root,
            root_dir=skill_root,
            skill_file=skill_file,
            allow_references=allow_references,
        )
        priorities[skill_id] = priority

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

    async def _run_audited_read(
        self,
        record: _RegisteredSkill,
        *,
        action: str,
        actor_id: str,
        trace_id: str,
        reader: Callable[[], _T],
        denied_extra: dict[str, Any] | None = None,
    ) -> _T:
        try:
            return await asyncio.to_thread(reader)
        except SecurityError as exc:
            if exc.error_code == "SKILL_PATH_TRAVERSAL":
                payload: dict[str, Any] = {"error_code": exc.error_code}
                if denied_extra:
                    payload.update(denied_extra)
                await self._record_audit(
                    trace_id=trace_id,
                    action=action,
                    actor_id=actor_id,
                    skill_id=record.entry.skill_id,
                    plugin_id=record.entry.plugin_id,
                    status=AuditStatus.DENIED,
                    payload_json=payload,
                )
            raise SecurityError(
                exc.error_code,
                exc.message,
                status_code=exc.status_code,
                trace_id=trace_id,
            ) from None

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
        body, references = await self._run_audited_read(
            record,
            action="skill.load",
            actor_id=actor_id,
            trace_id=resolved_trace_id,
            reader=lambda: _read_skill_body_sync(record),
        )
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
        """Load an attached reference document inside references/ with realpath verification."""
        resolved_trace_id = trace_id or str(uuid4())
        record = await self._require_record(
            skill_id,
            action="skill.load_reference",
            actor_id=actor_id,
            trace_id=resolved_trace_id,
        )
        normalized_path, content = await self._run_audited_read(
            record,
            action="skill.load_reference",
            actor_id=actor_id,
            trace_id=resolved_trace_id,
            reader=lambda: _read_reference_sync(record, relative_path),
            denied_extra={"requested_path": _sanitize_for_audit(relative_path)},
        )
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
