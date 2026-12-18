from __future__ import annotations

import asyncio
import sys
from collections.abc import Coroutine
from typing import Annotated, Any, TypeVar

import typer

from ubot.config import resolve_database_url, resolve_vault_key
from ubot.control.errors import SecurityError
from ubot.db.engine import create_db_engine, create_session_factory
from ubot.db.repositories import PostgresSecretRepository, SecretMetadata
from ubot.execution.vault import SecretVault

_T = TypeVar("_T")

app = typer.Typer(name="ubot", help="u-bot Ops Core CLI", no_args_is_help=True)
secret_app = typer.Typer(
    name="secret",
    help="Manage AES-256-GCM encrypted credentials in SecretVault.",
    no_args_is_help=True,
)
app.add_typer(secret_app, name="secret")


def _run_async(coro: Coroutine[Any, Any, _T]) -> _T:
    """Run an async coroutine using SelectorEventLoop on Windows for psycopg v3."""
    if sys.platform == "win32":
        with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
            return runner.run(coro)
    return asyncio.run(coro)


async def _set_secret_async(
    *,
    key: str,
    value: str,
    description: str | None,
    updated_by: str,
) -> SecretMetadata:
    engine = create_db_engine(resolve_database_url())
    try:
        repo = PostgresSecretRepository(create_session_factory(engine))
        vault = SecretVault(secret_repo=repo, master_key=resolve_vault_key())
        return await vault.set_secret(
            key,
            value,
            description=description,
            updated_by=updated_by,
        )
    finally:
        await engine.dispose()


async def _list_secrets_async() -> list[SecretMetadata]:
    engine = create_db_engine(resolve_database_url())
    try:
        repo = PostgresSecretRepository(create_session_factory(engine))
        vault = SecretVault(secret_repo=repo, master_key=None)
        return await vault.list_secrets()
    finally:
        await engine.dispose()


async def _delete_secret_async(key: str) -> bool:
    engine = create_db_engine(resolve_database_url())
    try:
        repo = PostgresSecretRepository(create_session_factory(engine))
        vault = SecretVault(secret_repo=repo, master_key=None)
        return await vault.delete_secret(key)
    finally:
        await engine.dispose()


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
