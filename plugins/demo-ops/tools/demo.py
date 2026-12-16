from __future__ import annotations

from typing import Any

from ubot.execution.plugin_host import ToolContext


async def ping_asset(arguments: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    target = arguments.get("target")
    if not isinstance(target, str) or not target.strip():
        raise ValueError("arguments.target must be a non-empty string")
    return {
        "target": target.strip(),
        "reachable": True,
        "latency_ms": 2.4,
    }
