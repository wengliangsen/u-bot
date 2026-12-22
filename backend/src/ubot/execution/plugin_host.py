from __future__ import annotations

import hashlib
import hmac
import importlib.util
import inspect
import os
import sys
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from types import MappingProxyType
from typing import Any, cast

import yaml
from pydantic import BaseModel, Field, ValidationError, field_validator

from ubot.config import AllowedPluginConfig, format_yaml_error_safely
from ubot.control.models import RiskLevel, SkillRole


class PluginLoadError(Exception):
    def __init__(
        self,
        error_code: str,
        message: str,
        plugin_id: str | None = None,
    ) -> None:
        super().__init__(message)
        self.error_code = error_code
        self.message = message
        self.plugin_id = plugin_id


@dataclass(frozen=True)
class ToolContext:
    trace_id: str
    actor_id: str
    plugin_id: str
    secrets: Mapping[str, str] = field(default_factory=lambda: MappingProxyType({}))


ToolHandler = Callable[[dict[str, Any], ToolContext], Awaitable[dict[str, Any]]]


class PluginPermissions(BaseModel):
    network: list[str] = Field(default_factory=list)
    secrets: list[str] = Field(default_factory=list)
    write_ops: bool = False


class PluginToolSpec(BaseModel):
    name: str
    entrypoint: str
    risk_level: RiskLevel
    timeout_sec: int = Field(default=30, ge=1)


class PluginSkillSpec(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    role: SkillRole | None = None
    path: str = Field(min_length=1)


class PluginManifest(BaseModel):
    apiVersion: str
    id: str
    name: str
    version: str
    description: str = ""
    permissions: PluginPermissions = Field(default_factory=PluginPermissions)
    tools: list[PluginToolSpec] = Field(default_factory=list)
    skills: list[PluginSkillSpec] = Field(default_factory=list)

    @field_validator("apiVersion")
    @classmethod
    def _validate_api_version(cls, value: str) -> str:
        if value != "ubot/v1":
            raise ValueError(f"Unsupported plugin apiVersion: {value}")
        return value

    @field_validator("tools")
    @classmethod
    def _validate_unique_tool_names(cls, tools: list[PluginToolSpec]) -> list[PluginToolSpec]:
        seen: set[str] = set()
        for tool in tools:
            if tool.name in seen:
                raise ValueError(f"Duplicate tool name in plugin manifest: {tool.name}")
            seen.add(tool.name)
        return tools


@dataclass(frozen=True)
class RegisteredTool:
    plugin_id: str
    name: str
    entrypoint: str
    risk_level: RiskLevel
    timeout_sec: int
    handler: ToolHandler


@dataclass(frozen=True)
class LoadedPlugin:
    id: str
    name: str
    version: str
    description: str
    sha256: str
    verified: bool
    permissions: PluginPermissions
    tools: tuple[RegisteredTool, ...]
    root_dir: Path | None = None
    discovered_dir: Path | None = None
    skills: tuple[PluginSkillSpec, ...] = ()


def _resolve_entrypoint_file(plugin_dir: Path, entrypoint: str) -> tuple[Path, str]:
    if ":" not in entrypoint:
        raise PluginLoadError(
            "PLUGIN_MANIFEST_INVALID",
            f"Invalid tool entrypoint '{entrypoint}', expected 'module.path:func_name'",
        )
    module_part, func_name = entrypoint.split(":", maxsplit=1)
    if not module_part or not func_name:
        raise PluginLoadError(
            "PLUGIN_MANIFEST_INVALID",
            f"Invalid tool entrypoint '{entrypoint}'",
        )
    rel_parts = module_part.split(".")
    if any(part in {"", ".", ".."} for part in rel_parts):
        raise PluginLoadError(
            "PLUGIN_MANIFEST_INVALID",
            f"Unsafe module path in entrypoint '{entrypoint}'",
        )
    candidate = (plugin_dir.joinpath(*rel_parts).with_suffix(".py")).resolve()
    root_resolved = plugin_dir.resolve()
    if root_resolved not in candidate.parents:
        raise PluginLoadError(
            "PLUGIN_MANIFEST_INVALID",
            f"Entrypoint path escapes plugin directory: '{entrypoint}'",
        )
    if not candidate.is_file():
        raise PluginLoadError(
            "PLUGIN_ENTRYPOINT_MISSING",
            f"Entrypoint file not found: {candidate}",
        )
    return candidate, func_name


def load_manifest(plugin_dir: Path) -> PluginManifest:
    manifest_path = plugin_dir / "plugin.yaml"
    if not manifest_path.is_file():
        raise PluginLoadError("PLUGIN_MANIFEST_MISSING", f"Missing plugin.yaml in {plugin_dir}")
    try:
        content = manifest_path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        raise PluginLoadError(
            "PLUGIN_MANIFEST_INVALID",
            f"Plugin manifest '{manifest_path}' is not valid UTF-8 text",
        ) from None
    try:
        raw = yaml.safe_load(content)
    except yaml.YAMLError as exc:
        raise PluginLoadError(
            "PLUGIN_MANIFEST_INVALID",
            f"Invalid YAML syntax in {manifest_path}: {format_yaml_error_safely(exc)}",
        ) from exc
    if not isinstance(raw, dict):
        raise PluginLoadError("PLUGIN_MANIFEST_INVALID", f"Invalid YAML mapping in {manifest_path}")
    try:
        return PluginManifest.model_validate(raw)
    except ValidationError as exc:
        raise PluginLoadError(
            "PLUGIN_MANIFEST_INVALID",
            f"Invalid plugin manifest in {manifest_path}: {exc}",
        ) from exc


def _resolve_plugin_skill_file(plugin_dir: Path, raw_path: str) -> Path:
    normalized = raw_path.replace("\\", "/")
    parts = normalized.split("/")
    if (
        not raw_path
        or raw_path.startswith(("/", "\\"))
        or "\x00" in raw_path
        or any(part in {"", ".", ".."} or ":" in part for part in parts)
        or parts[0] != "skills"
    ):
        raise PluginLoadError(
            "PLUGIN_MANIFEST_INVALID",
            f"Unsafe skill path in plugin manifest: '{raw_path}'",
        )
    resolved_dir = plugin_dir.resolve()
    expected_skills_dir = resolved_dir / "skills"
    skills_root = expected_skills_dir.resolve(strict=False)
    if expected_skills_dir.is_symlink() or skills_root != expected_skills_dir:
        raise PluginLoadError(
            "PLUGIN_MANIFEST_INVALID",
            f"Plugin skills directory must not be a symlink or junction: {expected_skills_dir}",
        )
    raw_candidate = resolved_dir.joinpath(*parts)
    candidate = raw_candidate.resolve(strict=False)
    if (
        raw_candidate.is_symlink()
        or candidate != raw_candidate
        or not candidate.is_relative_to(skills_root)
        or candidate == skills_root
    ):
        raise PluginLoadError(
            "PLUGIN_MANIFEST_INVALID",
            f"Skill path '{raw_path}' must reside inside plugin skills/ directory",
        )
    if not candidate.is_file():
        raise PluginLoadError(
            "PLUGIN_SKILL_MISSING",
            f"Declared skill file not found: {candidate}",
        )
    return candidate


def _collect_plugin_skill_files(resolved_dir: Path, parsed: PluginManifest) -> dict[str, Path]:
    """Collect all plugin skill files (skills/** + manifest skills[].path) for SHA-256 locking."""
    skill_files: dict[str, Path] = {}
    skills_dir = resolved_dir / "skills"
    if skills_dir.is_symlink() or skills_dir.exists():
        skills_root_real = skills_dir.resolve(strict=False)
        if (
            skills_dir.is_symlink()
            or skills_root_real != skills_dir
            or not skills_root_real.is_dir()
        ):
            raise PluginLoadError(
                "PLUGIN_MANIFEST_INVALID",
                f"Plugin skills directory escapes plugin root or is a link: {skills_dir}",
            )
        for current_root, dirnames, filenames in os.walk(skills_root_real, followlinks=False):
            root_path = Path(current_root)
            safe_dirs: list[str] = []
            for dirname in sorted(dirnames):
                subdir = root_path / dirname
                sub_real = subdir.resolve(strict=False)
                if (
                    subdir.is_symlink()
                    or sub_real != subdir
                    or not sub_real.is_relative_to(skills_root_real)
                ):
                    raise PluginLoadError(
                        "PLUGIN_MANIFEST_INVALID",
                        f"Plugin skills directory contains symlink or junction: {subdir}",
                    )
                safe_dirs.append(dirname)
            dirnames[:] = safe_dirs
            for filename in sorted(filenames):
                file_path = root_path / filename
                file_real = file_path.resolve(strict=False)
                if (
                    file_path.is_symlink()
                    or file_real != file_path
                    or not file_real.is_relative_to(skills_root_real)
                    or not file_real.is_file()
                ):
                    raise PluginLoadError(
                        "PLUGIN_MANIFEST_INVALID",
                        f"Plugin skill file escapes skills/ directory or is a link: {file_path}",
                    )
                rel_posix = file_real.relative_to(resolved_dir).as_posix()
                skill_files[rel_posix] = file_real

    for skill_spec in parsed.skills:
        file_path = _resolve_plugin_skill_file(resolved_dir, skill_spec.path)
        rel_posix = file_path.relative_to(resolved_dir).as_posix()
        skill_files[rel_posix] = file_path

    return skill_files


def _read_lf_bytes(path: Path) -> bytes:
    return path.read_bytes().replace(b"\r\n", b"\n")


def _update_framed_entry(
    hasher: Any,
    *,
    section: bytes,
    rel_posix: str,
    data: bytes,
) -> None:
    path_bytes = rel_posix.encode("utf-8")
    hasher.update(section)
    hasher.update(b"\x00")
    hasher.update(str(len(path_bytes)).encode("ascii"))
    hasher.update(b"\x00")
    hasher.update(path_bytes)
    hasher.update(b"\x00")
    hasher.update(str(len(data)).encode("ascii"))
    hasher.update(b"\x00")
    hasher.update(data)
    hasher.update(b"\n")


def compute_plugin_sha256(plugin_dir: Path, manifest: PluginManifest | None = None) -> str:
    """Hash length-framed LF-normalized plugin.yaml + entrypoints + plugin skill files."""
    resolved_dir = plugin_dir.resolve()
    parsed = manifest if manifest is not None else load_manifest(resolved_dir)
    manifest_path = resolved_dir / "plugin.yaml"

    entry_files: dict[str, Path] = {}
    for tool_spec in parsed.tools:
        file_path, _ = _resolve_entrypoint_file(resolved_dir, tool_spec.entrypoint)
        rel_posix = file_path.relative_to(resolved_dir).as_posix()
        entry_files[rel_posix] = file_path

    skill_files = _collect_plugin_skill_files(resolved_dir, parsed)

    hasher = hashlib.sha256()
    _update_framed_entry(
        hasher,
        section=b"manifest",
        rel_posix="plugin.yaml",
        data=_read_lf_bytes(manifest_path),
    )
    for rel_posix in sorted(entry_files):
        _update_framed_entry(
            hasher,
            section=b"entrypoint",
            rel_posix=rel_posix,
            data=_read_lf_bytes(entry_files[rel_posix]),
        )
    for rel_posix in sorted(skill_files):
        _update_framed_entry(
            hasher,
            section=b"skill",
            rel_posix=rel_posix,
            data=_read_lf_bytes(skill_files[rel_posix]),
        )
    return hasher.hexdigest()


class PluginHost:
    def __init__(self) -> None:
        self._plugins: dict[str, LoadedPlugin] = {}
        self._tools: dict[tuple[str, str], RegisteredTool] = {}

    def load_from_directories(
        self,
        directories: list[Path],
        allowed_plugins: Mapping[str, AllowedPluginConfig],
    ) -> None:
        for base_dir in directories:
            if not base_dir.is_dir():
                continue
            for child in sorted(base_dir.iterdir()):
                if not child.is_dir():
                    continue
                if not (child / "plugin.yaml").is_file():
                    continue
                self._load_single_plugin(child, allowed_plugins)

    def load_plugin_dir(
        self,
        plugin_dir: Path,
        allowed_plugins: Mapping[str, AllowedPluginConfig],
    ) -> LoadedPlugin:
        """Validate whitelist, SHA-256 lock, and load a single ubot/v1 plugin directory."""
        return self._load_single_plugin(plugin_dir, allowed_plugins)

    def _load_single_plugin(
        self,
        plugin_dir: Path,
        allowed_plugins: Mapping[str, AllowedPluginConfig],
    ) -> LoadedPlugin:
        manifest = load_manifest(plugin_dir)
        allowed = allowed_plugins.get(manifest.id)
        if allowed is None:
            raise PluginLoadError(
                "PLUGIN_NOT_ALLOWED",
                f"Plugin '{manifest.id}' is not in security.allowed_plugins",
                plugin_id=manifest.id,
            )

        try:
            actual_sha256 = compute_plugin_sha256(plugin_dir, manifest)
        except PluginLoadError as exc:
            if exc.plugin_id is None:
                raise PluginLoadError(exc.error_code, exc.message, plugin_id=manifest.id) from exc
            raise

        if not hmac.compare_digest(actual_sha256, allowed.sha256.lower()):
            raise PluginLoadError(
                "PLUGIN_HASH_MISMATCH",
                f"Plugin '{manifest.id}' SHA-256 mismatch",
                plugin_id=manifest.id,
            )

        if manifest.id in self._plugins:
            raise PluginLoadError(
                "PLUGIN_DUPLICATE",
                f"Plugin '{manifest.id}' is already loaded",
                plugin_id=manifest.id,
            )

        registered_tools: list[RegisteredTool] = []
        for tool_spec in manifest.tools:
            if tool_spec.risk_level is not RiskLevel.READ and not manifest.permissions.write_ops:
                raise PluginLoadError(
                    "PLUGIN_PERMISSION_MISMATCH",
                    f"Tool '{tool_spec.name}' declares write risk without write_ops permission",
                    plugin_id=manifest.id,
                )
            try:
                handler = self._import_handler(plugin_dir, manifest.id, tool_spec.entrypoint)
            except PluginLoadError as exc:
                if exc.plugin_id is None:
                    raise PluginLoadError(
                        exc.error_code,
                        exc.message,
                        plugin_id=manifest.id,
                    ) from exc
                raise
            tool = RegisteredTool(
                plugin_id=manifest.id,
                name=tool_spec.name,
                entrypoint=tool_spec.entrypoint,
                risk_level=tool_spec.risk_level,
                timeout_sec=tool_spec.timeout_sec,
                handler=handler,
            )
            registered_tools.append(tool)

        for tool in registered_tools:
            self._tools[(manifest.id, tool.name)] = tool
        loaded = LoadedPlugin(
            id=manifest.id,
            name=manifest.name,
            version=manifest.version,
            description=manifest.description,
            sha256=actual_sha256,
            verified=True,
            permissions=manifest.permissions,
            tools=tuple(registered_tools),
            root_dir=plugin_dir.resolve(),
            discovered_dir=plugin_dir.parent.resolve() / plugin_dir.name,
            skills=tuple(manifest.skills),
        )
        self._plugins[manifest.id] = loaded
        return loaded

    @staticmethod
    def _import_handler(plugin_dir: Path, plugin_id: str, entrypoint: str) -> ToolHandler:
        file_path, func_name = _resolve_entrypoint_file(plugin_dir, entrypoint)
        digest_tag = hashlib.sha256(str(file_path).encode("utf-8")).hexdigest()[:12]
        module_name = f"ubot_plugin_{plugin_id.replace('-', '_')}_{digest_tag}_{file_path.stem}"
        spec = importlib.util.spec_from_file_location(module_name, file_path)
        if spec is None or spec.loader is None:
            raise PluginLoadError(
                "PLUGIN_IMPORT_FAILED",
                f"Unable to create import spec for {file_path}",
                plugin_id=plugin_id,
            )
        module = importlib.util.module_from_spec(spec)
        sys.modules[module_name] = module
        try:
            spec.loader.exec_module(module)
        except Exception:
            sys.modules.pop(module_name, None)
            raise
        handler = getattr(module, func_name, None)
        if handler is None or not inspect.iscoroutinefunction(handler):
            raise PluginLoadError(
                "PLUGIN_ENTRYPOINT_INVALID",
                f"Entrypoint '{entrypoint}' must resolve to an async function",
                plugin_id=plugin_id,
            )
        return cast(ToolHandler, handler)

    def list_plugins(self) -> list[LoadedPlugin]:
        return list(self._plugins.values())

    def get_plugin(self, plugin_id: str) -> LoadedPlugin | None:
        return self._plugins.get(plugin_id)

    def get_tool(self, plugin_id: str, tool_name: str) -> RegisteredTool | None:
        return self._tools.get((plugin_id, tool_name))
