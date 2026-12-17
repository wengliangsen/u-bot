from __future__ import annotations

import hashlib
import json

from ubot.control.models import ActionIntent


def compute_intent_sha256(intent: ActionIntent) -> str:
    canonical = json.dumps(
        {
            "plugin_id": intent.plugin_id,
            "tool_name": intent.tool_name,
            "arguments": intent.arguments,
            "actor_id": intent.actor_id,
        },
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()
