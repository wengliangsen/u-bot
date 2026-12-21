from __future__ import annotations

import base64
import binascii
import fnmatch
import os
import re
from collections.abc import Iterator, Mapping, Sequence
from types import MappingProxyType
from typing import Any, TypeVar, overload

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from ubot.control.errors import SecurityError
from ubot.db.repositories import SecretMetadata, SecretRepository

_T = TypeVar("_T")
_SECRET_KEY_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$")
_B64URL_RE = re.compile(r"^[A-Za-z0-9_-]+={0,2}$")
_CIPHERTEXT_VERSION = "v1"
_NONCE_LEN = 12
_GCM_TAG_LEN = 16


def generate_vault_key() -> str:
    """Generate a random 32-byte AES-256 KEK encoded as Base64URL."""
    return base64.urlsafe_b64encode(os.urandom(32)).decode("ascii")


def _b64url_decode_strict(raw: str, *, require_canonical: bool = False) -> bytes:
    cleaned = raw if require_canonical else raw.strip()
    if not cleaned or not _B64URL_RE.fullmatch(cleaned):
        raise ValueError("Invalid Base64URL encoding")
    if len(cleaned) % 4 == 1 or ("=" in cleaned and len(cleaned) % 4 != 0):
        raise ValueError("Invalid Base64URL padding")
    padded = cleaned + "=" * (-len(cleaned) % 4)
    try:
        decoded = base64.urlsafe_b64decode(padded.encode("ascii"))
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Invalid Base64URL encoding") from exc
    canonical = base64.urlsafe_b64encode(decoded).decode("ascii")
    if require_canonical:
        if cleaned != canonical:
            raise ValueError("Non-canonical Base64URL encoding")
    elif cleaned != canonical and cleaned != canonical.rstrip("="):
        raise ValueError("Non-canonical Base64URL encoding")
    return decoded


def decode_vault_key(raw: str) -> bytes:
    """Decode and validate a 32-byte Base64URL KEK for AES-256-GCM."""
    key_bytes = _b64url_decode_strict(raw)
    if len(key_bytes) != 32:
        raise ValueError(
            f"UBOT_VAULT_KEY must decode to exactly 32 bytes (got {len(key_bytes)} bytes)"
        )
    return key_bytes


def validate_secret_key(key: str) -> str:
    if not _SECRET_KEY_RE.fullmatch(key):
        raise ValueError(
            "Secret key must be 1-128 chars matching [A-Za-z0-9][A-Za-z0-9._:/-]* "
            "(wildcards and whitespace are forbidden)"
        )
    return key


def is_secret_key_allowed(key: str, allowed_patterns: Sequence[str]) -> bool:
    return any(fnmatch.fnmatchcase(key, pattern) for pattern in allowed_patterns)


class ScopedSecretsMapping(Mapping[str, str]):
    """Read-only secret view injected into ToolContext; blocks undeclared key reads."""

    def __init__(
        self,
        *,
        plugin_id: str,
        allowed_patterns: Sequence[str],
        values: Mapping[str, str],
    ) -> None:
        self._plugin_id = plugin_id
        self._allowed_patterns = tuple(allowed_patterns)
        self._values: Mapping[str, str] = MappingProxyType(dict(values))

    def _assert_allowed(self, key: str) -> None:
        if not is_secret_key_allowed(key, self._allowed_patterns):
            raise SecurityError(
                "SECRET_ACCESS_DENIED",
                f"Plugin '{self._plugin_id}' is not permitted to access secret '{key}'",
                status_code=403,
            )

    def __getitem__(self, key: str) -> str:
        self._assert_allowed(key)
        return self._values[key]

    @overload
    def get(self, key: str) -> str | None: ...

    @overload
    def get(self, key: str, default: str) -> str: ...

    @overload
    def get(self, key: str, default: _T) -> str | _T: ...

    def get(self, key: str, default: Any = None) -> Any:
        self._assert_allowed(key)
        return self._values.get(key, default)

    def __contains__(self, key: object) -> bool:
        if not isinstance(key, str):
            return False
        self._assert_allowed(key)
        return key in self._values

    def __iter__(self) -> Iterator[str]:
        return iter(self._values)

    def __len__(self) -> int:
        return len(self._values)

    def __repr__(self) -> str:
        keys = sorted(self._values.keys())
        return f"ScopedSecretsMapping(plugin_id={self._plugin_id!r}, keys={keys!r})"


class SecretVault:
    """Execution-plane AES-256-GCM secret vault with external KEK and per-key AAD."""

    def __init__(
        self,
        *,
        secret_repo: SecretRepository,
        master_key: str | bytes | None = None,
    ) -> None:
        self._secret_repo = secret_repo
        if master_key is None:
            self._aead: AESGCM | None = None
        elif isinstance(master_key, bytes):
            if len(master_key) != 32:
                raise ValueError(
                    f"UBOT_VAULT_KEY must be exactly 32 bytes (got {len(master_key)} bytes)"
                )
            self._aead = AESGCM(master_key)
        else:
            self._aead = AESGCM(decode_vault_key(master_key))

    def _require_aead(self) -> AESGCM:
        if self._aead is None:
            raise SecurityError(
                "VAULT_KEY_MISSING",
                "SecretVault KEK is not configured (set UBOT_VAULT_KEY or backend/.vault.key)",
                status_code=503,
            )
        return self._aead

    def encrypt(self, key: str, plaintext: str) -> str:
        validated_key = validate_secret_key(key)
        aead = self._require_aead()
        nonce = os.urandom(_NONCE_LEN)
        ct_and_tag = aead.encrypt(
            nonce,
            plaintext.encode("utf-8"),
            validated_key.encode("utf-8"),
        )
        nonce_b64 = base64.urlsafe_b64encode(nonce).decode("ascii")
        ct_b64 = base64.urlsafe_b64encode(ct_and_tag).decode("ascii")
        return f"{_CIPHERTEXT_VERSION}:{nonce_b64}:{ct_b64}"

    def decrypt(self, key: str, ciphertext: str) -> str:
        aead = self._require_aead()
        parts = ciphertext.split(":")
        if len(parts) != 3 or parts[0] != _CIPHERTEXT_VERSION:
            raise SecurityError(
                "SECRET_DECRYPT_FAILED",
                f"Failed to decrypt secret '{key}': invalid ciphertext envelope",
                status_code=500,
            )
        try:
            nonce = _b64url_decode_strict(parts[1], require_canonical=True)
            ct_and_tag = _b64url_decode_strict(parts[2], require_canonical=True)
            if len(nonce) != _NONCE_LEN or len(ct_and_tag) < _GCM_TAG_LEN:
                raise ValueError("Invalid nonce or ciphertext length")
            plaintext_bytes = aead.decrypt(nonce, ct_and_tag, key.encode("utf-8"))
            return plaintext_bytes.decode("utf-8")
        except (InvalidTag, ValueError, UnicodeDecodeError) as exc:
            raise SecurityError(
                "SECRET_DECRYPT_FAILED",
                f"Failed to decrypt secret '{key}'",
                status_code=500,
            ) from exc

    async def set_secret(
        self,
        key: str,
        plaintext: str,
        *,
        description: str | None = None,
        updated_by: str = "cli:admin",
    ) -> SecretMetadata:
        validated_key = validate_secret_key(key)
        ciphertext = self.encrypt(validated_key, plaintext)
        return await self._secret_repo.upsert(
            key=validated_key,
            ciphertext=ciphertext,
            description=description,
            updated_by=updated_by,
        )

    async def get_secret(self, key: str) -> str | None:
        stored = await self._secret_repo.get(key)
        if stored is None:
            return None
        return self.decrypt(stored.key, stored.ciphertext)

    async def build_scoped_secrets(
        self,
        *,
        plugin_id: str,
        allowed_patterns: Sequence[str],
    ) -> ScopedSecretsMapping:
        patterns = tuple(allowed_patterns)
        if not patterns:
            return ScopedSecretsMapping(
                plugin_id=plugin_id,
                allowed_patterns=patterns,
                values={},
            )

        stored_rows = await self._secret_repo.list_all()
        matched_rows = [row for row in stored_rows if is_secret_key_allowed(row.key, patterns)]
        decrypted: dict[str, str] = {}
        for row in matched_rows:
            decrypted[row.key] = self.decrypt(row.key, row.ciphertext)
        return ScopedSecretsMapping(
            plugin_id=plugin_id,
            allowed_patterns=patterns,
            values=decrypted,
        )

    async def list_secrets(self) -> list[SecretMetadata]:
        return await self._secret_repo.list_metadata()

    async def delete_secret(self, key: str) -> bool:
        return await self._secret_repo.delete(key)
