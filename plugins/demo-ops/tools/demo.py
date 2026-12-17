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


async def restart_demo_service(arguments: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    service_name = arguments.get("service_name")
    if not isinstance(service_name, str) or not service_name.strip():
        raise ValueError("arguments.service_name must be a non-empty string")
    return {
        "service_name": service_name.strip(),
        "status": "restarted",
        "actor_id": ctx.actor_id,
        "trace_id": ctx.trace_id,
    }
