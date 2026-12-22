from __future__ import annotations

import os
from collections.abc import Mapping
from pathlib import Path
from urllib.parse import urlsplit

import yaml
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pydantic import BaseModel, ValidationError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from ubot.config import (
    load_settings,
    resolve_config_file_path,
    resolve_database_url,
    resolve_plugin_runtime_config,
    resolve_vault_key,
)
from ubot.control.redactor import Redactor
from ubot.execution.plugin_host import PluginHost, PluginLoadError

REQUIRED_M0_TABLES: tuple[str, ...] = (
    "users",
    "system_flags",
    "approvals",
    "execution_tokens",
    "audit_spans",
    "secrets",
    "assets",
    "incidents",
)


class DoctorCheckResult(BaseModel):
    name: str
    ok: bool
    summary: str
    detail: str | None = None
    hint: str | None = None


class DoctorReport(BaseModel):
    ok: bool
    checks: list[DoctorCheckResult]


def _extract_db_password(database_url: str) -> str | None:
    try:
        parsed = urlsplit(database_url)
    except ValueError:
        return None
    return parsed.password


def _format_safe_db_target(database_url: str) -> str:
    try:
        parsed = urlsplit(database_url)
    except ValueError:
        return "<invalid-database-url>"
    host = parsed.hostname or "localhost"
    port = f":{parsed.port}" if parsed.port else ""
    db_name = parsed.path.lstrip("/") or "<default>"
    return f"{host}{port}/{db_name}"


def _format_validation_error_without_inputs(exc: ValidationError) -> str:
    parts: list[str] = []
    for err in exc.errors(include_input=False):
        loc = ".".join(str(segment) for segment in err.get("loc", ()))
        msg = str(err.get("msg", "validation error"))
        parts.append(f"{loc}: {msg}" if loc else msg)
    return "; ".join(parts) or "Configuration validation failed"


def _check_config(
    *,
    config_path: Path | None = None,
    env_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
) -> DoctorCheckResult:
    cfg_file = resolve_config_file_path(config_path=config_path, environ=environ)
    if not cfg_file.is_file():
        return DoctorCheckResult(
            name="config",
            ok=False,
            summary="Configuration file not found",
            detail=f"Missing config file: {cfg_file}",
            hint="Create backend/config/core.yaml or point UBOT_CONFIG_FILE to an existing file.",
        )

    try:
        settings = load_settings(
            config_path=config_path,
            env_path=env_path,
            environ=environ,
        )
    except ValidationError as exc:
        return DoctorCheckResult(
            name="config",
            ok=False,
            summary="Configuration validation failed",
            detail=Redactor().redact_text(_format_validation_error_without_inputs(exc)),
            hint="Verify backend/config/core.yaml, backend/.env, and required UBOT_* env vars.",
        )
    except (ValueError, OSError, yaml.YAMLError) as exc:
        return DoctorCheckResult(
            name="config",
            ok=False,
            summary="Configuration validation failed",
            detail=Redactor().redact_text(str(exc)),
            hint="Verify backend/config/core.yaml, backend/.env, and required UBOT_* env vars.",
        )

    return DoctorCheckResult(
        name="config",
        ok=True,
        summary=(
            f"Configuration valid (provider={settings.model_router.default_provider}, "
            f"daily_token_budget={settings.model_router.daily_token_budget}, "
            f"allowed_plugins={len(settings.security.allowed_plugins)})"
        ),
    )


async def _check_database(
    *,
    config_path: Path | None = None,
    env_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
) -> DoctorCheckResult:
    try:
        database_url = resolve_database_url(
            config_path=config_path,
            env_path=env_path,
            environ=environ,
        )
    except (ValueError, OSError, yaml.YAMLError) as exc:
        return DoctorCheckResult(
            name="database",
            ok=False,
            summary="Failed to resolve UBOT_DATABASE_URL",
            detail=Redactor().redact_text(str(exc)),
            hint="Set UBOT_DATABASE_URL in backend/.env or process environment.",
        )

    safe_target = _format_safe_db_target(database_url)
    db_password = _extract_db_password(database_url)
    extra_secrets = (db_password,) if db_password else ()
    redactor = Redactor()

    engine: AsyncEngine | None = None
    try:
        engine = create_async_engine(
            database_url,
            pool_pre_ping=True,
            connect_args={"connect_timeout": 5},
        )
        async with engine.connect() as conn:
            ping = await conn.execute(text("SELECT 1"))
            if ping.scalar() != 1:
                return DoctorCheckResult(
                    name="database",
                    ok=False,
                    summary=f"Database health query returned unexpected result ({safe_target})",
                )
            tables_res = await conn.execute(
                text(
                    """
                    SELECT table_name
                    FROM information_schema.tables
                    WHERE table_schema = current_schema()
                    """
                )
            )
            existing_tables = {row[0] for row in tables_res.all()}
            missing_tables = [t for t in REQUIRED_M0_TABLES if t not in existing_tables]
            if missing_tables:
                return DoctorCheckResult(
                    name="database",
                    ok=False,
                    summary=f"Database reachable ({safe_target}) but missing required M0 tables",
                    detail=f"Missing tables: {', '.join(missing_tables)}",
                    hint="Run 'cd backend && uv run alembic upgrade head'.",
                )

            alembic_ver: str | None = None
            if "alembic_version" in existing_tables:
                ver_res = await conn.execute(text("SELECT version_num FROM alembic_version"))
                versions = [str(row[0]) for row in ver_res.all()]
                alembic_ver = ", ".join(versions) if versions else None
    except (SQLAlchemyError, OSError, ValueError, RuntimeError, ImportError) as exc:
        return DoctorCheckResult(
            name="database",
            ok=False,
            summary=f"Unable to connect to PostgreSQL ({safe_target})",
            detail=redactor.redact_text(str(exc), extra_secrets=extra_secrets),
            hint="Start PostgreSQL (docker compose up -d) and verify UBOT_DATABASE_URL.",
        )
    finally:
        if engine is not None:
            await engine.dispose()

    ver_suffix = f", alembic={alembic_ver}" if alembic_ver else ""
    return DoctorCheckResult(
        name="database",
        ok=True,
        summary=(
            f"PostgreSQL reachable ({safe_target}), "
            f"{len(REQUIRED_M0_TABLES)}/{len(REQUIRED_M0_TABLES)} M0 tables present{ver_suffix}"
        ),
    )


def _check_vault_key(
    *,
    env_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
) -> DoctorCheckResult:
    from ubot.execution.vault import decode_vault_key

    try:
        raw_key = resolve_vault_key(env_path=env_path, environ=environ)
    except PermissionError as exc:
        return DoctorCheckResult(
            name="vault_key",
            ok=False,
            summary="SecretVault KEK file permissions are too permissive",
            detail=str(exc),
            hint="Restrict backend/.vault.key permissions to owner-only (chmod 0400).",
        )
    except OSError as exc:
        return DoctorCheckResult(
            name="vault_key",
            ok=False,
            summary="Unable to read SecretVault KEK",
            detail=str(exc),
            hint="Set UBOT_VAULT_KEY or create a readable backend/.vault.key.",
        )

    if raw_key is None:
        return DoctorCheckResult(
            name="vault_key",
            ok=False,
            summary="SecretVault KEK is not configured",
            detail="Neither UBOT_VAULT_KEY nor backend/.vault.key provides a master key",
            hint=(
                "Generate a 32-byte Base64URL key and set UBOT_VAULT_KEY "
                "or write backend/.vault.key."
            ),
        )

    redactor = Redactor()
    try:
        key_bytes = decode_vault_key(raw_key)
        aead = AESGCM(key_bytes)
        nonce = os.urandom(12)
        probe = b"ubot-doctor-vault-self-test"
        ct = aead.encrypt(nonce, probe, b"ubot_doctor_probe")
        if aead.decrypt(nonce, ct, b"ubot_doctor_probe") != probe:
            raise ValueError("AES-256-GCM round-trip mismatch")
    except ValueError as exc:
        return DoctorCheckResult(
            name="vault_key",
            ok=False,
            summary="SecretVault KEK is invalid",
            detail=redactor.redact_text(str(exc), extra_secrets=(raw_key,)),
            hint="Provide a valid 32-byte Base64URL key in UBOT_VAULT_KEY or backend/.vault.key.",
        )

    return DoctorCheckResult(
        name="vault_key",
        ok=True,
        summary="SecretVault KEK valid (32-byte AES-256-GCM self-test passed)",
    )


def _check_plugins(
    *,
    config_path: Path | None = None,
    env_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
) -> DoctorCheckResult:
    try:
        runtime_cfg = resolve_plugin_runtime_config(
            config_path=config_path,
            env_path=env_path,
            environ=environ,
        )
    except ValidationError as exc:
        return DoctorCheckResult(
            name="plugins",
            ok=False,
            summary="Failed to resolve plugin configuration",
            detail=Redactor().redact_text(_format_validation_error_without_inputs(exc)),
            hint="Check plugins.directories and security.allowed_plugins in core.yaml.",
        )
    except (ValueError, OSError, yaml.YAMLError) as exc:
        return DoctorCheckResult(
            name="plugins",
            ok=False,
            summary="Failed to resolve plugin configuration",
            detail=Redactor().redact_text(str(exc)),
            hint="Check plugins.directories and security.allowed_plugins in core.yaml.",
        )

    plugin_dirs = runtime_cfg.plugin_dirs
    allowed_plugins = runtime_cfg.allowed_plugins
    host = PluginHost()
    errors: list[str] = []
    discovered_count = 0

    for base_dir in plugin_dirs:
        if not base_dir.is_dir():
            errors.append(f"PLUGIN_DIR_MISSING: plugin directory not found ({base_dir})")
            continue
        for child in sorted(base_dir.iterdir()):
            if not child.is_dir() or not (child / "plugin.yaml").is_file():
                continue
            discovered_count += 1
            try:
                host.load_plugin_dir(child, allowed_plugins)
            except PluginLoadError as exc:
                errors.append(f"{exc.error_code}: {exc.message}")
            except Exception as exc:
                errors.append(f"PLUGIN_IMPORT_FAILED: {child.name}: {exc}")

    loaded_ids = {plugin.id for plugin in host.list_plugins()}
    for allowed_id in sorted(allowed_plugins):
        if allowed_id not in loaded_ids and not any(allowed_id in err for err in errors):
            errors.append(
                f"PLUGIN_MISSING: allowlisted plugin '{allowed_id}' was not found in plugin dirs"
            )

    if errors:
        return DoctorCheckResult(
            name="plugins",
            ok=False,
            summary=f"Plugin whitelist/SHA-256 verification failed ({len(errors)} issue(s))",
            detail="; ".join(errors),
            hint=(
                "Audit plugin files and update security.allowed_plugins.<id>.sha256 "
                "in backend/config/core.yaml only after reviewing changes."
            ),
        )

    return DoctorCheckResult(
        name="plugins",
        ok=True,
        summary=(
            f"{len(loaded_ids)}/{discovered_count} plugin(s) verified against "
            f"whitelist & SHA-256 lock ({', '.join(sorted(loaded_ids)) or 'none'})"
        ),
    )


async def run_doctor_checks(
    *,
    config_path: Path | None = None,
    env_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
) -> DoctorReport:
    """Run all M0 deployment self-checks without short-circuiting on the first failure."""
    checks = [
        _check_config(config_path=config_path, env_path=env_path, environ=environ),
        await _check_database(config_path=config_path, env_path=env_path, environ=environ),
        _check_vault_key(env_path=env_path, environ=environ),
        _check_plugins(config_path=config_path, env_path=env_path, environ=environ),
    ]
    return DoctorReport(ok=all(c.ok for c in checks), checks=checks)
