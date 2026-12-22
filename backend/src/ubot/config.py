from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import yaml
from dotenv import dotenv_values
from pydantic import BaseModel, Field, field_validator, model_validator


class AllowedPluginConfig(BaseModel):
    sha256: str


class SecuritySettings(BaseModel):
    token_ttl_sec: int = Field(default=60, ge=1)
    approval_ttl_sec: int = Field(default=1800, ge=1)
    allowed_plugins: dict[str, AllowedPluginConfig] = Field(default_factory=dict)


class PluginsSettings(BaseModel):
    directories: list[str] = Field(default_factory=lambda: ["plugins"])


class SkillsSettings(BaseModel):
    directories: list[str] = Field(default_factory=lambda: ["skills", "plugins"])
    enable_user_home_skills: bool = False


class ModelRouterSettings(BaseModel):
    default_provider: Literal["mock", "openai_compatible"] = "mock"
    daily_token_budget: int = Field(default=500000, ge=0)
    model: str = Field(default="ubot-mock-v1", min_length=1, max_length=128)
    base_url: str | None = None
    api_key: str | None = Field(default=None, repr=False)
    timeout_sec: float = Field(default=30.0, gt=0)
    max_retries: int = Field(default=2, ge=0, le=5)

    @model_validator(mode="after")
    def _validate_provider_fields(self) -> ModelRouterSettings:
        if self.default_provider == "openai_compatible":
            if not self.base_url or not self.base_url.startswith(("http://", "https://")):
                raise ValueError(
                    "model_router.base_url (http:// or https://) is required "
                    "when default_provider='openai_compatible'"
                )
            if not self.api_key or not self.api_key.strip():
                raise ValueError(
                    "model_router.api_key (UBOT_LLM_API_KEY) is required "
                    "when default_provider='openai_compatible'"
                )
        return self


@dataclass(frozen=True)
class ResolvedSkillSources:
    controlled_dirs: list[Path]
    audited_plugin_roots: tuple[Path, ...]
    enable_user_home_skills: bool


@dataclass(frozen=True)
class PluginRuntimeConfig:
    project_root: Path
    plugin_dirs: list[Path]
    allowed_plugins: dict[str, AllowedPluginConfig]


@dataclass(frozen=True)
class SkillRuntimeConfig:
    project_root: Path
    plugin_dirs: list[Path]
    allowed_plugins: dict[str, AllowedPluginConfig]
    skill_sources: ResolvedSkillSources


def _resolve_dir_list(project_root: Path, raw_dirs: list[str]) -> list[Path]:
    resolved: list[Path] = []
    for raw_dir in raw_dirs:
        candidate = Path(raw_dir).expanduser()
        if not candidate.is_absolute():
            candidate = project_root / candidate
        resolved.append(candidate)
    return resolved


def _resolve_skill_sources(
    project_root: Path,
    plugin_dirs: list[Path],
    skills: SkillsSettings,
) -> ResolvedSkillSources:
    plugin_roots = [path.resolve() for path in plugin_dirs]
    reserved_plugins_root = (project_root / "plugins").resolve()
    controlled_dirs: list[Path] = []
    matched_plugin_roots: list[Path] = []
    for candidate in _resolve_dir_list(project_root, skills.directories):
        resolved_candidate = candidate.resolve()
        matched_root = next(
            (
                root
                for root in plugin_roots
                if resolved_candidate == root or resolved_candidate.is_relative_to(root)
            ),
            None,
        )
        if matched_root is not None:
            if matched_root not in matched_plugin_roots:
                matched_plugin_roots.append(matched_root)
            continue
        if any(root.is_relative_to(resolved_candidate) for root in plugin_roots):
            continue
        if resolved_candidate == reserved_plugins_root or resolved_candidate.is_relative_to(
            reserved_plugins_root
        ):
            continue
        if reserved_plugins_root.is_relative_to(resolved_candidate):
            continue
        controlled_dirs.append(candidate)
    return ResolvedSkillSources(
        controlled_dirs=controlled_dirs,
        audited_plugin_roots=tuple(matched_plugin_roots),
        enable_user_home_skills=skills.enable_user_home_skills,
    )


class Settings(BaseModel):
    database_url: str = "postgresql+psycopg://ubot:ubot@localhost:5432/ubot"
    hmac_secret: str
    jwt_secret: str
    jwt_ttl_sec: int = Field(default=3600, ge=60)
    vault_key: str | None = None
    admin_password: str | None = None
    security: SecuritySettings = Field(default_factory=SecuritySettings)
    plugins: PluginsSettings = Field(default_factory=PluginsSettings)
    skills: SkillsSettings = Field(default_factory=SkillsSettings)
    model_router: ModelRouterSettings = Field(default_factory=ModelRouterSettings)
    project_root: Path

    @field_validator("hmac_secret", "jwt_secret")
    @classmethod
    def _validate_secret_length(cls, value: str) -> str:
        if len(value.encode("utf-8")) < 32:
            raise ValueError("Secret must be at least 32 bytes long")
        return value

    def resolve_plugin_dirs(self) -> list[Path]:
        return _resolve_dir_list(self.project_root, self.plugins.directories)

    def resolve_skill_sources(self) -> ResolvedSkillSources:
        return _resolve_skill_sources(
            self.project_root,
            self.resolve_plugin_dirs(),
            self.skills,
        )


def default_backend_dir() -> Path:
    return Path(__file__).resolve().parents[2]


def default_project_root() -> Path:
    return default_backend_dir().parent


def _read_yaml(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        content = path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        raise ValueError(f"File '{path}' is not valid UTF-8 text") from None
    loaded = yaml.safe_load(content)
    if loaded is None:
        return {}
    if not isinstance(loaded, dict):
        raise ValueError(f"Expected YAML mapping in {path}")
    return loaded


def format_yaml_error_safely(exc: yaml.YAMLError) -> str:
    """Format YAML parse errors with problem and coordinates only (never raw snippets)."""
    if isinstance(exc, yaml.MarkedYAMLError):
        problem = exc.problem or "Invalid YAML syntax"
        mark = exc.problem_mark or exc.context_mark
        if mark is not None:
            return f"YAML syntax error at line {mark.line + 1}, column {mark.column + 1}: {problem}"
        return f"YAML syntax error: {problem}"
    return f"YAML syntax error ({type(exc).__name__})"


def _require_yaml_mapping(yaml_data: Mapping[str, Any], key: str) -> dict[str, Any]:
    raw = yaml_data.get(key)
    if raw is None:
        return {}
    if not isinstance(raw, Mapping):
        raise ValueError(f"Expected YAML mapping for '{key}' section")
    return dict(raw)


DEFAULT_DATABASE_URL = "postgresql+psycopg://ubot:ubot@localhost:5432/ubot"


def _load_dotenv_map(
    env_path: Path | None,
    env_source: Mapping[str, str],
) -> dict[str, str]:
    backend_dir = default_backend_dir()
    if env_path is not None:
        dotenv_file = env_path
    elif (env_override := env_source.get("UBOT_ENV_FILE")) is not None and env_override != "":
        dotenv_file = Path(env_override)
    else:
        dotenv_file = backend_dir / ".env"
    if not dotenv_file.exists():
        return {}
    try:
        values = dotenv_values(dotenv_file, encoding="utf-8")
    except UnicodeDecodeError:
        raise ValueError(f"File '{dotenv_file}' is not valid UTF-8 text") from None
    return {key: val for key, val in values.items() if val is not None}


def resolve_config_file_path(
    *,
    config_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
) -> Path:
    backend_dir = default_backend_dir()
    env_source = os.environ if environ is None else environ
    if config_path is not None:
        return config_path
    if (cfg_override := env_source.get("UBOT_CONFIG_FILE")) is not None and cfg_override != "":
        return Path(cfg_override)
    return backend_dir / "config" / "core.yaml"


def _load_config_sources(
    *,
    config_path: Path | None = None,
    env_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
) -> tuple[dict[str, Any], dict[str, str], Mapping[str, str]]:
    env_source = os.environ if environ is None else environ
    yaml_file = resolve_config_file_path(config_path=config_path, environ=env_source)
    yaml_data = _read_yaml(yaml_file)
    dotenv_map = _load_dotenv_map(env_path, env_source)
    return yaml_data, dotenv_map, env_source


def _parse_bool_flag(raw: str, *, key: str) -> bool:
    normalized = raw.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise ValueError(f"Invalid boolean value for {key}: {raw!r}")


def _resolve_project_root(
    project_root: Path | None,
    env_source: Mapping[str, str],
    dotenv_map: Mapping[str, str],
) -> Path:
    if project_root is not None:
        return project_root
    if (root_override := _pick_env(env_source, dotenv_map, "UBOT_PROJECT_ROOT")) is not None:
        return Path(root_override)
    return default_project_root()


def _build_skills_settings(
    yaml_data: Mapping[str, Any],
    env_source: Mapping[str, str],
    dotenv_map: Mapping[str, str],
) -> SkillsSettings:
    skills_data = _require_yaml_mapping(yaml_data, "skills")
    if (
        enable_home_raw := _pick_env(env_source, dotenv_map, "UBOT_ENABLE_USER_HOME_SKILLS")
    ) is not None:
        skills_data["enable_user_home_skills"] = _parse_bool_flag(
            enable_home_raw,
            key="UBOT_ENABLE_USER_HOME_SKILLS",
        )
    return SkillsSettings.model_validate(skills_data)


def _build_model_router_settings(
    yaml_data: Mapping[str, Any],
    env_source: Mapping[str, str],
    dotenv_map: Mapping[str, str],
) -> ModelRouterSettings:
    mr_data = _require_yaml_mapping(yaml_data, "model_router")
    if (provider := _pick_env(env_source, dotenv_map, "UBOT_LLM_PROVIDER")) is not None:
        mr_data["default_provider"] = provider.strip()
    if (budget_raw := _pick_env(env_source, dotenv_map, "UBOT_DAILY_TOKEN_BUDGET")) is not None:
        try:
            mr_data["daily_token_budget"] = int(budget_raw)
        except ValueError as exc:
            raise ValueError(
                f"Invalid integer value for UBOT_DAILY_TOKEN_BUDGET: {budget_raw!r}"
            ) from exc
    if (base_url := _pick_env(env_source, dotenv_map, "UBOT_LLM_BASE_URL")) is not None:
        mr_data["base_url"] = base_url.strip()
    if (api_key := _pick_env(env_source, dotenv_map, "UBOT_LLM_API_KEY")) is not None:
        mr_data["api_key"] = api_key.strip()
    if (model := _pick_env(env_source, dotenv_map, "UBOT_LLM_MODEL")) is not None:
        mr_data["model"] = model.strip()
    return ModelRouterSettings.model_validate(mr_data)


def resolve_plugin_runtime_config(
    *,
    config_path: Path | None = None,
    env_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
    project_root: Path | None = None,
) -> PluginRuntimeConfig:
    """Resolve PluginHost directories and allowlist without requiring app signing secrets."""
    yaml_data, dotenv_map, env_source = _load_config_sources(
        config_path=config_path,
        env_path=env_path,
        environ=environ,
    )
    root = _resolve_project_root(project_root, env_source, dotenv_map)
    security_settings = SecuritySettings.model_validate(
        _require_yaml_mapping(yaml_data, "security")
    )
    plugins_settings = PluginsSettings.model_validate(_require_yaml_mapping(yaml_data, "plugins"))
    plugin_dirs = _resolve_dir_list(root, plugins_settings.directories)
    return PluginRuntimeConfig(
        project_root=root,
        plugin_dirs=plugin_dirs,
        allowed_plugins=security_settings.allowed_plugins,
    )


def resolve_skill_runtime_config(
    *,
    config_path: Path | None = None,
    env_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
    project_root: Path | None = None,
) -> SkillRuntimeConfig:
    """Resolve SkillRegistry and PluginHost config without requiring app signing secrets."""
    yaml_data, dotenv_map, env_source = _load_config_sources(
        config_path=config_path,
        env_path=env_path,
        environ=environ,
    )
    root = _resolve_project_root(project_root, env_source, dotenv_map)
    security_settings = SecuritySettings.model_validate(
        _require_yaml_mapping(yaml_data, "security")
    )
    plugins_settings = PluginsSettings.model_validate(_require_yaml_mapping(yaml_data, "plugins"))
    skills_settings = _build_skills_settings(yaml_data, env_source, dotenv_map)
    plugin_dirs = _resolve_dir_list(root, plugins_settings.directories)
    return SkillRuntimeConfig(
        project_root=root,
        plugin_dirs=plugin_dirs,
        allowed_plugins=security_settings.allowed_plugins,
        skill_sources=_resolve_skill_sources(root, plugin_dirs, skills_settings),
    )


def _pick_env(
    env_source: Mapping[str, str],
    dotenv_map: Mapping[str, str],
    key: str,
    default: str | None = None,
) -> str | None:
    if key in env_source and env_source[key] != "":
        return env_source[key]
    if key in dotenv_map and dotenv_map[key] != "":
        return dotenv_map[key]
    return default


def resolve_database_url(
    *,
    config_path: Path | None = None,
    env_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
) -> str:
    """Resolve database URL without requiring unrelated application signing secrets."""
    yaml_data, dotenv_map, env_source = _load_config_sources(
        config_path=config_path,
        env_path=env_path,
        environ=environ,
    )
    database_url: object = _pick_env(
        env_source,
        dotenv_map,
        "UBOT_DATABASE_URL",
        yaml_data.get("database_url", DEFAULT_DATABASE_URL),
    )
    if not isinstance(database_url, str) or not database_url.strip():
        raise ValueError("UBOT_DATABASE_URL must be a non-empty string")
    return database_url


def _read_restricted_vault_key_file(key_file: Path) -> str | None:
    if not key_file.is_file():
        return None
    if os.name != "nt":
        mode = key_file.stat().st_mode
        if mode & 0o077:
            raise PermissionError(
                f"Vault key file '{key_file}' has overly permissive mode {oct(mode & 0o777)}; "
                "restrict permissions to owner-only (e.g. chmod 0400)"
            )
    try:
        cleaned = key_file.read_text(encoding="utf-8").strip()
    except UnicodeDecodeError:
        raise ValueError(f"File '{key_file}' is not valid UTF-8 text") from None
    return cleaned or None


def _resolve_vault_key_from_sources(
    env_source: Mapping[str, str],
    dotenv_map: Mapping[str, str],
    *,
    vault_key_path: Path | None = None,
) -> str | None:
    from_env = _pick_env(env_source, dotenv_map, "UBOT_VAULT_KEY")
    if from_env is not None:
        cleaned = from_env.strip()
        if cleaned:
            return cleaned

    if vault_key_path is not None:
        key_file = vault_key_path
    elif (
        key_file_override := _pick_env(env_source, dotenv_map, "UBOT_VAULT_KEY_FILE")
    ) is not None:
        key_file = Path(key_file_override)
    else:
        key_file = default_backend_dir() / ".vault.key"
    return _read_restricted_vault_key_file(key_file)


def resolve_vault_key(
    *,
    env_path: Path | None = None,
    vault_key_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
) -> str | None:
    """Resolve SecretVault KEK: process env > backend/.env > backend/.vault.key."""
    env_source = os.environ if environ is None else environ
    dotenv_map = _load_dotenv_map(env_path, env_source)
    return _resolve_vault_key_from_sources(
        env_source,
        dotenv_map,
        vault_key_path=vault_key_path,
    )


def load_settings(
    *,
    config_path: Path | None = None,
    env_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
    project_root: Path | None = None,
) -> Settings:
    """Load settings: process env > backend/.env > backend/config/core.yaml."""
    yaml_data, dotenv_map, env_source = _load_config_sources(
        config_path=config_path,
        env_path=env_path,
        environ=environ,
    )
    root = _resolve_project_root(project_root, env_source, dotenv_map)

    security_data = _require_yaml_mapping(yaml_data, "security")
    if (ttl_override := _pick_env(env_source, dotenv_map, "UBOT_TOKEN_TTL_SEC")) is not None:
        security_data["token_ttl_sec"] = int(ttl_override)

    plugins_data = _require_yaml_mapping(yaml_data, "plugins")
    skills_settings = _build_skills_settings(yaml_data, env_source, dotenv_map)
    model_router_settings = _build_model_router_settings(yaml_data, env_source, dotenv_map)

    database_url: object = _pick_env(
        env_source,
        dotenv_map,
        "UBOT_DATABASE_URL",
        yaml_data.get("database_url", DEFAULT_DATABASE_URL),
    )
    hmac_secret = _pick_env(
        env_source, dotenv_map, "UBOT_HMAC_SECRET", yaml_data.get("hmac_secret")
    )
    jwt_secret = _pick_env(env_source, dotenv_map, "UBOT_JWT_SECRET", yaml_data.get("jwt_secret"))
    admin_password = _pick_env(
        env_source,
        dotenv_map,
        "UBOT_ADMIN_PASSWORD",
        yaml_data.get("admin_password"),
    )
    jwt_ttl_raw = _pick_env(
        env_source,
        dotenv_map,
        "UBOT_JWT_TTL_SEC",
        str(yaml_data.get("jwt_ttl_sec", 3600)),
    )
    vault_key = _resolve_vault_key_from_sources(env_source, dotenv_map)

    if hmac_secret is None:
        raise ValueError("UBOT_HMAC_SECRET must be configured")
    if jwt_secret is None:
        raise ValueError("UBOT_JWT_SECRET must be configured")
    if not isinstance(database_url, str) or not database_url.strip():
        raise ValueError("UBOT_DATABASE_URL must be a non-empty string")

    return Settings(
        database_url=database_url,
        hmac_secret=hmac_secret,
        jwt_secret=jwt_secret,
        jwt_ttl_sec=int(jwt_ttl_raw) if jwt_ttl_raw is not None else 3600,
        vault_key=vault_key,
        admin_password=admin_password,
        security=SecuritySettings.model_validate(security_data),
        plugins=PluginsSettings.model_validate(plugins_data),
        skills=skills_settings,
        model_router=model_router_settings,
        project_root=root,
    )
