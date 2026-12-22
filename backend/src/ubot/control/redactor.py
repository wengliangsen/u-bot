from __future__ import annotations

import dataclasses
import math
import re
from collections.abc import Iterable, Mapping
from typing import Any

from pydantic import BaseModel

REDACTED_PLACEHOLDER = "[REDACTED]"
_MIN_EXACT_SECRET_LEN = 4

# Normalize camelCase / snake_case / kebab-case / dot / colon / slash keys.
_CAMEL_BOUNDARY_RE = re.compile(r"([a-z0-9])([A-Z])")
_KEY_SEP_RE = re.compile(r"[-.:/]+")
_SENSITIVE_KEY_TOKENS: tuple[str, ...] = (
    "password",
    "passwd",
    "secret",
    "token",
    "api_key",
    "apikey",
    "private_key",
    "privatekey",
    "authorization",
    "cookie",
)
_TOKEN_METRIC_KEYS: frozenset[str] = frozenset(
    {
        "prompt_tokens",
        "completion_tokens",
        "total_tokens",
        "used_tokens",
        "remaining_tokens",
        "daily_tokens_used",
        "daily_token_budget",
        "estimated_prompt_tokens",
        "max_tokens",
    }
)

# Common credential / bearer patterns (carefully excluding UUIDs and 64-hex SHA-256 digests).
_PATTERN_REPLACEMENTS: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(
            r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"
        ),
        REDACTED_PLACEHOLDER,
    ),
    (
        re.compile(r"(?i)\b(Bearer)\s+[^\s\"';,]+"),
        rf"\1 {REDACTED_PLACEHOLDER}",
    ),
    (
        re.compile(r"(?i)\b(Basic)\s+[A-Za-z0-9+/=]{8,}"),
        rf"\1 {REDACTED_PLACEHOLDER}",
    ),
    (
        re.compile(
            r"(?<![A-Za-z0-9_-])"
            r"eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"
            r"(?![A-Za-z0-9_-])"
        ),
        REDACTED_PLACEHOLDER,
    ),
    (
        re.compile(r"(?<![A-Za-z0-9_-])sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-])"),
        REDACTED_PLACEHOLDER,
    ),
    (
        re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b"),
        REDACTED_PLACEHOLDER,
    ),
    (
        re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b"),
        REDACTED_PLACEHOLDER,
    ),
    (
        re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
        REDACTED_PLACEHOLDER,
    ),
    (
        re.compile(r"(?<![A-Za-z0-9_-])xox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9_-])"),
        REDACTED_PLACEHOLDER,
    ),
)


def is_sensitive_key(key: str) -> bool:
    normalized = _KEY_SEP_RE.sub("_", _CAMEL_BOUNDARY_RE.sub(r"\1_\2", key).lower())
    if normalized in _TOKEN_METRIC_KEYS:
        return False
    return any(token in normalized for token in _SENSITIVE_KEY_TOKENS)


def _sanitize_pg_text(text: str) -> str:
    """Make text safe for PostgreSQL TEXT/JSONB (no NUL bytes or lone UTF-8 surrogates)."""
    cleaned = text.replace("\x00", "\\x00") if "\x00" in text else text
    try:
        cleaned.encode("utf-8")
    except UnicodeEncodeError:
        cleaned = cleaned.encode("utf-8", errors="replace").decode("utf-8")
    return cleaned


def _prepare_exact_secrets(extra_secrets: Iterable[str]) -> tuple[str, ...]:
    unique = {
        secret
        for secret in extra_secrets
        if isinstance(secret, str) and len(secret) >= _MIN_EXACT_SECRET_LEN
    }
    # Longest first so a shorter secret substring cannot break a longer secret match.
    return tuple(sorted(unique, key=len, reverse=True))


class Redactor:
    """Deterministic bidirectional redactor for ToolBus outputs and AuditSpan payloads."""

    def redact_text(self, text: str, *, extra_secrets: Iterable[str] = ()) -> str:
        secrets = _prepare_exact_secrets(extra_secrets)
        return self._redact_text_prepared(text, secrets)

    def redact(self, value: Any, *, extra_secrets: Iterable[str] = ()) -> Any:
        secrets = _prepare_exact_secrets(extra_secrets)
        return self._redact_value(value, secrets)

    def _redact_text_prepared(self, text: str, secrets: tuple[str, ...]) -> str:
        spans: list[tuple[int, int, str]] = []
        for pattern, replacement in _PATTERN_REPLACEMENTS:
            for match in pattern.finditer(text):
                spans.append((match.start(), match.end(), match.expand(replacement)))
        for secret in secrets:
            pos = 0
            while (idx := text.find(secret, pos)) != -1:
                spans.append((idx, idx + len(secret), REDACTED_PLACEHOLDER))
                pos = idx + 1

        if not spans:
            return _sanitize_pg_text(text)

        spans.sort(key=lambda item: (item[0], -item[1]))
        merged: list[tuple[int, int, str]] = []
        for start, end, rep in spans:
            if not merged:
                merged.append((start, end, rep))
                continue
            prev_start, prev_end, prev_rep = merged[-1]
            if start < prev_end:
                new_end = max(prev_end, end)
                if new_end > prev_end:
                    new_rep = REDACTED_PLACEHOLDER
                elif prev_rep != REDACTED_PLACEHOLDER and rep == REDACTED_PLACEHOLDER:
                    new_rep = REDACTED_PLACEHOLDER if text[start:end] in prev_rep else prev_rep
                else:
                    new_rep = prev_rep
                merged[-1] = (prev_start, new_end, new_rep)
            else:
                merged.append((start, end, rep))

        chunks: list[str] = []
        cursor = 0
        for start, end, rep in merged:
            if start > cursor:
                chunks.append(text[cursor:start])
            chunks.append(rep)
            cursor = end
        if cursor < len(text):
            chunks.append(text[cursor:])
        return _sanitize_pg_text("".join(chunks))

    def _redact_value(self, value: Any, secrets: tuple[str, ...]) -> Any:
        if isinstance(value, str):
            return self._redact_text_prepared(value, secrets)
        if isinstance(value, (bytes, bytearray)):
            decoded = bytes(value).decode("utf-8", errors="replace")
            return self._redact_text_prepared(decoded, secrets)
        if isinstance(value, float) and not math.isfinite(value):
            return str(value)
        if value is None or isinstance(value, (bool, int, float)):
            return value
        if isinstance(value, BaseModel):
            return self._redact_value(value.model_dump(mode="python"), secrets)
        if dataclasses.is_dataclass(value) and not isinstance(value, type):
            return self._redact_value(
                {field.name: getattr(value, field.name) for field in dataclasses.fields(value)},
                secrets,
            )
        if isinstance(value, Mapping):
            redacted_dict: dict[Any, Any] = {}
            for raw_key, raw_val in value.items():
                out_key = (
                    self._redact_text_prepared(raw_key, secrets)
                    if isinstance(raw_key, str)
                    else raw_key
                )
                if isinstance(raw_key, str) and is_sensitive_key(raw_key):
                    redacted_dict[out_key] = REDACTED_PLACEHOLDER
                else:
                    redacted_dict[out_key] = self._redact_value(raw_val, secrets)
            return redacted_dict
        if isinstance(value, list):
            return [self._redact_value(item, secrets) for item in value]
        if isinstance(value, tuple):
            return tuple(self._redact_value(item, secrets) for item in value)
        if isinstance(value, (set, frozenset)):
            return [self._redact_value(item, secrets) for item in value]
        return self._redact_text_prepared(str(value), secrets)
