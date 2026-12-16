from __future__ import annotations

from typing import Any

from ubot.control.errors import SecurityError
from ubot.control.hashing import compute_intent_sha256
from ubot.control.models import ActionIntent, AuditPlane, AuditSpan, AuditStatus
from ubot.control.tokens import ExecutionTokenService
from ubot.db.repositories import AuditSpanRepository, ExecutionTokenRepository
from ubot.execution.plugin_host import PluginHost, ToolContext


class ToolBus:
    def __init__(
        self,
        *,
        plugin_host: PluginHost,
        token_service: ExecutionTokenService,
        token_repo: ExecutionTokenRepository,
        audit_repo: AuditSpanRepository,
    ) -> None:
        self._plugin_host = plugin_host
        self._token_service = token_service
        self._token_repo = token_repo
        self._audit_repo = audit_repo

    async def execute(self, intent: ActionIntent, execution_token: str) -> dict[str, Any]:
        claims = self._token_service.verify_signature_and_claims(execution_token)

        actual_sha256 = compute_intent_sha256(intent)
        if (
            claims.intent_sha256 != actual_sha256
            or claims.actor_id != intent.actor_id
            or claims.plugin_id != intent.plugin_id
            or claims.tool_name != intent.tool_name
        ):
            await self._audit_repo.append(
                AuditSpan(
                    trace_id=intent.trace_id,
                    plane=AuditPlane.EXECUTION,
                    action="tool.execute",
                    actor_id=intent.actor_id,
                    plugin_id=intent.plugin_id,
                    tool_name=intent.tool_name,
                    status=AuditStatus.DENIED,
                    payload_json={"error_code": "TOKEN_TAMPERED", "jti": claims.jti},
                )
            )
            raise SecurityError(
                "TOKEN_TAMPERED",
                "ActionIntent does not match ExecutionToken binding",
            )

        tool = self._plugin_host.get_tool(intent.plugin_id, intent.tool_name)
        if tool is None:
            raise SecurityError("TOOL_NOT_FOUND", "Requested plugin tool is not registered")

        # Consume ExecutionToken BEFORE executing tool; never refund on tool error (ADR-0001).
        consume_outcome = await self._token_repo.consume_atomically(claims.jti)
        if not consume_outcome.consumed:
            error_code = consume_outcome.error_code or "TOKEN_INVALID"
            await self._audit_repo.append(
                AuditSpan(
                    trace_id=intent.trace_id,
                    plane=AuditPlane.EXECUTION,
                    action="tool.execute",
                    actor_id=intent.actor_id,
                    plugin_id=intent.plugin_id,
                    tool_name=intent.tool_name,
                    status=AuditStatus.DENIED,
                    payload_json={"error_code": error_code, "jti": claims.jti},
                )
            )
            raise SecurityError(error_code, f"ExecutionToken rejected: {error_code}")

        started_span = await self._audit_repo.append(
            AuditSpan(
                trace_id=intent.trace_id,
                plane=AuditPlane.EXECUTION,
                action="tool.execute",
                actor_id=intent.actor_id,
                plugin_id=intent.plugin_id,
                tool_name=intent.tool_name,
                status=AuditStatus.STARTED,
                payload_json={
                    "jti": claims.jti,
                    "intent_sha256": actual_sha256,
                    "arguments": intent.arguments,
                },
            )
        )

        ctx = ToolContext(
            trace_id=intent.trace_id,
            actor_id=intent.actor_id,
            plugin_id=intent.plugin_id,
        )
        try:
            output = await tool.handler(intent.arguments, ctx)
        except Exception as exc:
            await self._audit_repo.append(
                AuditSpan(
                    trace_id=intent.trace_id,
                    parent_span_id=started_span.id,
                    plane=AuditPlane.EXECUTION,
                    action="tool.execute",
                    actor_id=intent.actor_id,
                    plugin_id=intent.plugin_id,
                    tool_name=intent.tool_name,
                    status=AuditStatus.FAILED,
                    payload_json={"jti": claims.jti, "error": str(exc)},
                )
            )
            raise

        await self._audit_repo.append(
            AuditSpan(
                trace_id=intent.trace_id,
                parent_span_id=started_span.id,
                plane=AuditPlane.EXECUTION,
                action="tool.execute",
                actor_id=intent.actor_id,
                plugin_id=intent.plugin_id,
                tool_name=intent.tool_name,
                status=AuditStatus.COMPLETED,
                payload_json={"jti": claims.jti, "output": output},
            )
        )
        return output
