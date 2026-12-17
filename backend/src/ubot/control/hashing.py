from __future__ import annotations

import hashlib
import json
from typing import Any

from ubot.control.models import ActionIntent


def _canonicalize_json_value(value: Any) -> Any:
    """Normalize JSON numbers so hashes stay stable across PostgreSQL JSONB round-trips."""
    if isinstance(value, float):
        if value.is_integer():
            return int(value)
        return value
    if isinstance(value, dict):
        return {key: _canonicalize_json_value(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_canonicalize_json_value(item) for item in value]
    return value


def compute_intent_sha256(intent: ActionIntent) -> str:
    canonical = json.dumps(
        {
            "plugin_id": intent.plugin_id,
            "tool_name": intent.tool_name,
            "arguments": _canonicalize_json_value(intent.arguments),
            "actor_id": intent.actor_id,
        },
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()
