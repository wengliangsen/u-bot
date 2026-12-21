from __future__ import annotations

import asyncio
import sys
from collections.abc import AsyncIterator, Coroutine
from contextlib import asynccontextmanager
from typing import Annotated, Any, TypeVar

import typer

from ubot.agents.skill_registry import SkillRegistry, SkillRole
from ubot.config import (
    resolve_database_url,
    resolve_skill_runtime_config,
    resolve_vault_key,
)
from ubot.control.errors import SecurityError
from ubot.db.engine import create_db_engine, create_session_factory
from ubot.db.repositories import PostgresSecretRepository, SecretMetadata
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
app.add_typer(secret_app, name="secret")
app.add_typer(skill_app, name="skill")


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


def _build_cli_skill_registry(*, include_user_home: bool | None) -> SkillRegistry:
    runtime_cfg = resolve_skill_runtime_config()
    loaded_plugins = []
    if runtime_cfg.skill_sources.include_audited_plugins:
        plugin_host = PluginHost()
        plugin_host.load_from_directories(
            runtime_cfg.plugin_dirs,
            runtime_cfg.allowed_plugins,
        )
        loaded_plugins = plugin_host.list_plugins()
    enable_home = (
        include_user_home
        if include_user_home is not None
        else runtime_cfg.skill_sources.enable_user_home_skills
    )
    return SkillRegistry(
        controlled_dirs=runtime_cfg.skill_sources.controlled_dirs,
        loaded_plugins=loaded_plugins,
        enable_user_home_skills=enable_home,
        user_home_skills_dir=runtime_cfg.skill_sources.user_home_skills_dir,
    )


@skill_app.command("list")
def skill_list(
    role: Annotated[
        SkillRole | None,
        typer.Option("--role", help="Filter by agent role (executor, approver, verifier)"),
    ] = None,
    include_user_home: Annotated[
        bool | None,
        typer.Option(
            "--include-user-home/--no-include-user-home",
            help="Override core.yaml enable_user_home_skills for local dev inspection",
        ),
    ] = None,
) -> None:
    """List SkillRegistry Frontmatter-only metadata index without loading bodies."""
    try:
        registry = _build_cli_skill_registry(include_user_home=include_user_home)
    except (PluginLoadError, ValueError) as exc:
        typer.echo(f"Error: {exc}", err=True)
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


@skill_app.command("show")
def skill_show(
    skill_id: Annotated[str, typer.Argument(help="Indexed skill_id to load on demand")],
    ref: Annotated[
        str | None,
        typer.Option("--ref", help="Optional relative reference document path inside skill root"),
    ] = None,
    include_user_home: Annotated[
        bool | None,
        typer.Option(
            "--include-user-home/--no-include-user-home",
            help="Override core.yaml enable_user_home_skills for local dev inspection",
        ),
    ] = None,
) -> None:
    """Load and display a Skill body (or attached reference doc) on demand."""
    try:
        registry = _build_cli_skill_registry(include_user_home=include_user_home)
        if ref is not None:
            ref_doc = _run_async(
                registry.load_reference(skill_id, ref, actor_id="cli:operator")
            )
            typer.echo(ref_doc.content)
            return
        detail = _run_async(registry.load_skill(skill_id, actor_id="cli:operator"))
    except SecurityError as exc:
        typer.echo(f"Error [{exc.error_code}]: {exc.message}", err=True)
        raise typer.Exit(code=1) from None
    except (PluginLoadError, ValueError) as exc:
        typer.echo(f"Error: {exc}", err=True)
        raise typer.Exit(code=1) from None

    tags_str = ", ".join(detail.tags) if detail.tags else "-"
    typer.echo(f"# {detail.name} ({detail.skill_id})")
    typer.echo(f"role: {detail.role.value} | source: {detail.source.value} | tags: {tags_str}")
    if detail.references:
        typer.echo(f"references: {', '.join(detail.references)}")
    typer.echo("")
    typer.echo(detail.body)
