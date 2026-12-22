from __future__ import annotations

import asyncio
import sys
from collections.abc import AsyncIterator, Coroutine
from contextlib import asynccontextmanager
from typing import Annotated, Any, TypeVar

import typer
import yaml

from ubot.agents.skill_registry import (
    SkillDetail,
    SkillReference,
    SkillRegistry,
    filter_plugins_by_roots,
)
from ubot.config import (
    format_yaml_error_safely,
    resolve_database_url,
    resolve_plugin_runtime_config,
    resolve_skill_runtime_config,
    resolve_vault_key,
)
from ubot.control.errors import SecurityError
from ubot.control.models import SkillRole, validate_pg_json_value
from ubot.control.redactor import Redactor
from ubot.db.engine import create_db_engine, create_session_factory
from ubot.db.repositories import (
    PostgresAuditSpanRepository,
    PostgresSecretRepository,
    SecretMetadata,
)
from ubot.doctor import run_doctor_checks
from ubot.execution.plugin_host import PluginHost, PluginLoadError
from ubot.execution.vault import SecretVault

_T = TypeVar("_T")

app = typer.Typer(name="ubot", help="u-bot Ops Core CLI", no_args_is_help=True)
secret_app = typer.Typer(
    name="secret",
    help="Manage AES-256-GCM encrypted credentials in SecretVault.",
    no_args_is_help=True,
)
skill_app = typer.Typer(
    name="skill",
    help="Inspect SkillRegistry progressive-disclosure index and content.",
    no_args_is_help=True,
)
plugin_app = typer.Typer(
    name="plugin",
    help="Inspect allowlisted ubot/v1 plugins and SHA-256 verification status.",
    no_args_is_help=True,
)
app.add_typer(secret_app, name="secret")
app.add_typer(skill_app, name="skill")
app.add_typer(plugin_app, name="plugin")


def _run_async(coro: Coroutine[Any, Any, _T]) -> _T:
    """Run an async coroutine using SelectorEventLoop on Windows for psycopg v3."""
    if sys.platform == "win32":
        with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
            return runner.run(coro)
    return asyncio.run(coro)


@asynccontextmanager
async def _open_vault(*, with_master_key: bool) -> AsyncIterator[SecretVault]:
    engine = create_db_engine(resolve_database_url())
    try:
        repo = PostgresSecretRepository(create_session_factory(engine))
        master_key = resolve_vault_key() if with_master_key else None
        yield SecretVault(secret_repo=repo, master_key=master_key)
    finally:
        await engine.dispose()


async def _set_secret_async(
    *,
    key: str,
    value: str,
    description: str | None,
    updated_by: str,
) -> SecretMetadata:
    async with _open_vault(with_master_key=True) as vault:
        return await vault.set_secret(
            key,
            value,
            description=description,
            updated_by=updated_by,
        )


async def _list_secrets_async() -> list[SecretMetadata]:
    async with _open_vault(with_master_key=False) as vault:
        return await vault.list_secrets()


async def _delete_secret_async(key: str) -> bool:
    async with _open_vault(with_master_key=False) as vault:
        return await vault.delete_secret(key)


@secret_app.command("set")
def secret_set(
    key: Annotated[str, typer.Argument(help="Secret key name (e.g. demo_api_key)")],
    value: Annotated[
        str | None,
        typer.Option("--value", help="Secret plaintext value (prompts hidden input if omitted)"),
    ] = None,
    description: Annotated[
        str | None,
        typer.Option("--description", "-d", help="Optional human-readable description"),
    ] = None,
    updated_by: Annotated[
        str,
        typer.Option("--updated-by", help="Actor identifier recorded as updater"),
    ] = "cli:admin",
) -> None:
    """Encrypt and store a secret in PostgreSQL SecretVault without echoing plaintext."""
    plaintext = (
        value
        if value is not None
        else typer.prompt("Secret value", hide_input=True, confirmation_prompt=True)
    )
    try:
        meta = _run_async(
            _set_secret_async(
                key=key,
                value=plaintext,
                description=description,
                updated_by=updated_by,
            )
        )
    except SecurityError as exc:
        typer.echo(f"Error [{exc.error_code}]: {exc.message}", err=True)
        raise typer.Exit(code=1) from None
    except ValueError as exc:
        typer.echo(f"Error: {exc}", err=True)
        raise typer.Exit(code=1) from None

    typer.echo(f"Stored encrypted secret '{meta.key}' (updated_by={meta.updated_by})")


@secret_app.command("list")
def secret_list() -> None:
    """List stored secret keys and metadata (never echoes plaintext or ciphertext)."""
    items = _run_async(_list_secrets_async())
    if not items:
        typer.echo("No secrets stored.")
        return
    for item in items:
        desc = item.description or "-"
        typer.echo(
            f"{item.key}\tupdated_by={item.updated_by}\t"
            f"updated_at={item.updated_at.isoformat()}\tdescription={desc}"
        )


@secret_app.command("delete")
def secret_delete(
    key: Annotated[str, typer.Argument(help="Secret key name to delete")],
) -> None:
    """Delete an encrypted secret from SecretVault."""
    deleted = _run_async(_delete_secret_async(key))
    if not deleted:
        typer.echo(f"Error: secret '{key}' not found", err=True)
        raise typer.Exit(code=1)
    typer.echo(f"Deleted secret '{key}'")


def _build_cli_skill_registry(
    *,
    audit_repo: PostgresAuditSpanRepository | None = None,
) -> SkillRegistry:
    runtime_cfg = resolve_skill_runtime_config()
    loaded_plugins = []
    if runtime_cfg.skill_sources.audited_plugin_roots:
        plugin_host = PluginHost()
        plugin_host.load_from_directories(
            runtime_cfg.plugin_dirs,
            runtime_cfg.allowed_plugins,
        )
        loaded_plugins = filter_plugins_by_roots(
            plugin_host.list_plugins(),
            runtime_cfg.skill_sources.audited_plugin_roots,
        )
    return SkillRegistry(
        controlled_dirs=runtime_cfg.skill_sources.controlled_dirs,
        loaded_plugins=loaded_plugins,
        enable_user_home_skills=runtime_cfg.skill_sources.enable_user_home_skills,
        audit_repo=audit_repo,
    )


async def _load_cli_skill_async(
    *,
    skill_id: str,
    ref: str | None,
    actor_id: str,
) -> SkillDetail | SkillReference:
    engine = create_db_engine(resolve_database_url())
    try:
        audit_repo = PostgresAuditSpanRepository(
            create_session_factory(engine),
            redactor=Redactor(),
        )
        registry = _build_cli_skill_registry(audit_repo=audit_repo)
        if ref is not None:
            return await registry.load_reference(skill_id, ref, actor_id=actor_id)
        return await registry.load_skill(skill_id, actor_id=actor_id)
    finally:
        await engine.dispose()


@skill_app.command("list")
def skill_list(
    role: Annotated[
        SkillRole | None,
        typer.Option("--role", help="Filter by agent role (executor, approver, verifier)"),
    ] = None,
) -> None:
    """List SkillRegistry Frontmatter-only metadata index without loading bodies."""
    try:
        registry = _build_cli_skill_registry()
    except yaml.YAMLError as exc:
        typer.echo(f"Error: {Redactor().redact_text(format_yaml_error_safely(exc))}", err=True)
        raise typer.Exit(code=1) from None
    except (PluginLoadError, ValueError, OSError) as exc:
        typer.echo(f"Error: {Redactor().redact_text(str(exc))}", err=True)
        raise typer.Exit(code=1) from None

    items = registry.list_skills(role=role)
    if not items:
        typer.echo("No skills indexed.")
        return
    for item in items:
        tags_str = ",".join(item.tags) if item.tags else "-"
        src = f"{item.source.value}:{item.plugin_id}" if item.plugin_id else item.source.value
        typer.echo(
            f"{item.skill_id}\trole={item.role.value}\tsource={src}\t"
            f"tags={tags_str}\tdescription={item.description}"
        )


def _validate_cli_actor_id(actor_id: str) -> str:
    cleaned = str(validate_pg_json_value(actor_id)).strip()
    if not cleaned:
        raise ValueError("actor_id must not be blank")
    if len(cleaned) > 128:
        raise ValueError("actor_id must be at most 128 characters")
    return cleaned


@skill_app.command("show")
def skill_show(
    skill_id: Annotated[str, typer.Argument(help="Indexed skill_id to load on demand")],
    ref: Annotated[
        str | None,
        typer.Option("--ref", help="Optional relative reference document path inside references/"),
    ] = None,
    actor_id: Annotated[
        str,
        typer.Option("--actor-id", help="Actor identifier recorded in AuditSpan"),
    ] = "cli:operator",
) -> None:
    """Load and display a Skill body (or attached reference doc) on demand and record AuditSpan."""
    try:
        validated_actor = _validate_cli_actor_id(actor_id)
        loaded = _run_async(
            _load_cli_skill_async(skill_id=skill_id, ref=ref, actor_id=validated_actor)
        )
    except SecurityError as exc:
        typer.echo(f"Error [{exc.error_code}]: {exc.message}", err=True)
        raise typer.Exit(code=1) from None
    except yaml.YAMLError as exc:
        typer.echo(f"Error: {Redactor().redact_text(format_yaml_error_safely(exc))}", err=True)
        raise typer.Exit(code=1) from None
    except (PluginLoadError, ValueError, OSError) as exc:
        typer.echo(f"Error: {Redactor().redact_text(str(exc))}", err=True)
        raise typer.Exit(code=1) from None

    if isinstance(loaded, SkillReference):
        typer.echo(loaded.content)
        return

    tags_str = ", ".join(loaded.tags) if loaded.tags else "-"
    typer.echo(f"# {loaded.name} ({loaded.skill_id})")
    typer.echo(
        f"role: {loaded.role.value} | source: {loaded.source.value} | "
        f"tags: {tags_str} | trace_id: {loaded.trace_id}"
    )
    if loaded.references:
        typer.echo(f"references: {', '.join(loaded.references)}")
    typer.echo("")
    typer.echo(loaded.body)


@plugin_app.command("list")
def plugin_list() -> None:
    """Verify and list allowlisted ubot/v1 plugins and their registered tools."""
    try:
        runtime_cfg = resolve_plugin_runtime_config()
        host = PluginHost()
        host.load_from_directories(runtime_cfg.plugin_dirs, runtime_cfg.allowed_plugins)
    except yaml.YAMLError as exc:
        typer.echo(f"Error: {Redactor().redact_text(format_yaml_error_safely(exc))}", err=True)
        raise typer.Exit(code=1) from None
    except (PluginLoadError, ValueError, OSError) as exc:
        typer.echo(f"Error: {Redactor().redact_text(str(exc))}", err=True)
        raise typer.Exit(code=1) from None

    plugins = host.list_plugins()
    if not plugins:
        typer.echo("No plugins loaded.")
        return
    for plugin in plugins:
        tools_str = ", ".join(f"{t.name}({t.risk_level.value})" for t in plugin.tools) or "-"
        typer.echo(
            f"{plugin.id}\tv{plugin.version}\tverified={plugin.verified}\t"
            f"sha256={plugin.sha256[:12]}...\ttools={tools_str}"
        )


@app.command("doctor")
def doctor(
    json_output: Annotated[
        bool,
        typer.Option("--json", help="Emit machine-readable JSON diagnostic report"),
    ] = False,
) -> None:
    """Run health self-checks for configuration, PostgreSQL, SecretVault KEK, and plugin hashes."""
    report = _run_async(run_doctor_checks())
    if json_output:
        typer.echo(report.model_dump_json(indent=2))
    else:
        for check in report.checks:
            status_tag = "[PASS]" if check.ok else "[FAIL]"
            typer.echo(f"{status_tag} {check.name}: {check.summary}")
            if check.detail:
                typer.echo(f"       detail: {check.detail}")
            if check.hint:
                typer.echo(f"       hint:   {check.hint}")
        passed = sum(1 for c in report.checks if c.ok)
        typer.echo(f"Doctor summary: {passed}/{len(report.checks)} checks passed")

    if not report.ok:
        raise typer.Exit(code=1)


@app.command("run")
def run_server(
    host: Annotated[str, typer.Option("--host", help="Bind host")] = "127.0.0.1",
    port: Annotated[int, typer.Option("--port", help="Bind port")] = 8000,
) -> None:
    """Start the u-bot FastAPI backend server."""
    import uvicorn

    config = uvicorn.Config(
        "ubot.main:create_app",
        factory=True,
        host=host,
        port=port,
    )
    server = uvicorn.Server(config)
    _run_async(server.serve())
