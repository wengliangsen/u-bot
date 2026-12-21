from __future__ import annotations

import asyncio
from typing import Any

from ubot.control.errors import SecurityError
from ubot.control.hashing import compute_intent_sha256
from ubot.control.kill_switch import KILL_SWITCH_ACTIVE_CODE, KillSwitchService
from ubot.control.models import ActionIntent, AuditPlane, AuditSpan, AuditStatus, RiskLevel
from ubot.control.redactor import Redactor
from ubot.control.tokens import ExecutionTokenService
from ubot.db.repositories import AuditSpanRepository, ExecutionTokenRepository
from ubot.execution.plugin_host import PluginHost, ToolContext
from ubot.execution.vault import ScopedSecretsMapping, SecretVault


class ToolBus:
    def __init__(
        self,
        *,
        plugin_host: PluginHost,
        token_service: ExecutionTokenService,
        token_repo: ExecutionTokenRepository,
        audit_repo: AuditSpanRepository,
        secret_vault: SecretVault | None = None,
        redactor: Redactor | None = None,
        kill_switch: KillSwitchService | None = None,
    ) -> None:
        self._plugin_host = plugin_host
        self._token_service = token_service
        self._token_repo = token_repo
        self._audit_repo = audit_repo
        self._secret_vault = secret_vault
        self._redactor = redactor if redactor is not None else Redactor()
        self._kill_switch = kill_switch

    async def execute(self, intent: ActionIntent, execution_token: str) -> dict[str, Any]:
        try:
            claims = self._token_service.verify_signature_and_claims(execution_token)
        except SecurityError as exc:
            await self._audit_repo.append(
                AuditSpan.for_intent(
                    intent,
                    plane=AuditPlane.EXECUTION,
                    action="tool.execute",
                    status=AuditStatus.DENIED,
                    payload_json={"error_code": exc.error_code},
                )
            )
            raise

        actual_sha256 = compute_intent_sha256(intent)
        if (
            claims.intent_sha256 != actual_sha256
            or claims.actor_id != intent.actor_id
            or claims.plugin_id != intent.plugin_id
            or claims.tool_name != intent.tool_name
        ):
            await self._audit_repo.append(
                AuditSpan.for_intent(
                    intent,
                    plane=AuditPlane.EXECUTION,
                    action="tool.execute",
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

        plugin = self._plugin_host.get_plugin(intent.plugin_id)
        if tool.risk_level is not RiskLevel.READ and (
            plugin is None or not plugin.permissions.write_ops
        ):
            await self._audit_repo.append(
                AuditSpan.for_intent(
                    intent,
                    plane=AuditPlane.EXECUTION,
                    action="tool.execute",
                    status=AuditStatus.DENIED,
                    payload_json={
                        "error_code": "PLUGIN_WRITE_NOT_PERMITTED",
                        "jti": claims.jti,
                    },
                )
            )
            raise SecurityError(
                "PLUGIN_WRITE_NOT_PERMITTED",
                f"Plugin '{intent.plugin_id}' is not permitted to execute write tools",
                status_code=403,
            )

        is_write_tool = tool.risk_level is not RiskLevel.READ
        enforce_kill_switch = is_write_tool and self._kill_switch is not None
        if (
            enforce_kill_switch
            and self._kill_switch is not None
            and await self._kill_switch.is_active()
        ):
            await self._audit_repo.append(
                AuditSpan.for_intent(
                    intent,
                    plane=AuditPlane.EXECUTION,
                    action="tool.execute",
                    status=AuditStatus.DENIED,
                    payload_json={
                        "error_code": KILL_SWITCH_ACTIVE_CODE,
                        "jti": claims.jti,
                    },
                )
            )
            raise SecurityError(
                KILL_SWITCH_ACTIVE_CODE,
                "Global KillSwitch is active; non-read tool execution is blocked",
                status_code=503,
            )

        # Consume ExecutionToken BEFORE executing tool; never refund on tool error (ADR-0001).
        consume_outcome = await self._token_repo.consume_atomically(
            claims.jti,
            reject_if_kill_switch_active=enforce_kill_switch,
        )
        if not consume_outcome.consumed:
            error_code = consume_outcome.error_code or "TOKEN_INVALID"
            await self._audit_repo.append(
                AuditSpan.for_intent(
                    intent,
                    plane=AuditPlane.EXECUTION,
                    action="tool.execute",
                    status=AuditStatus.DENIED,
                    payload_json={"error_code": error_code, "jti": claims.jti},
                )
            )
            if error_code == KILL_SWITCH_ACTIVE_CODE:
                raise SecurityError(
                    KILL_SWITCH_ACTIVE_CODE,
                    "Global KillSwitch is active; non-read tool execution is blocked",
                    status_code=503,
                )
            raise SecurityError(error_code, f"ExecutionToken rejected: {error_code}")

        allowed_secret_patterns = plugin.permissions.secrets if plugin is not None else []
        try:
            if self._secret_vault is not None:
                scoped_secrets = await self._secret_vault.build_scoped_secrets(
                    plugin_id=intent.plugin_id,
                    allowed_patterns=allowed_secret_patterns,
                )
            else:
                scoped_secrets = ScopedSecretsMapping(
                    plugin_id=intent.plugin_id,
                    allowed_patterns=allowed_secret_patterns,
                    values={},
                )
        except SecurityError as exc:
            await self._audit_repo.append(
                AuditSpan.for_intent(
                    intent,
                    plane=AuditPlane.EXECUTION,
                    action="tool.execute",
                    status=AuditStatus.FAILED,
                    payload_json={
                        "jti": claims.jti,
                        "error_code": exc.error_code,
                        "error": self._redactor.redact_text(exc.message),
                    },
                )
            )
            raise

        injected_secret_values = tuple(scoped_secrets.values())
        started_candidate = AuditSpan.for_intent(
            intent,
            plane=AuditPlane.EXECUTION,
            action="tool.execute",
            status=AuditStatus.STARTED,
            payload_json=self._redactor.redact(
                {
                    "jti": claims.jti,
                    "intent_sha256": actual_sha256,
                    "arguments": intent.arguments,
                },
                extra_secrets=injected_secret_values,
            ),
        )
        try:
            started_span = await self._audit_repo.append(started_candidate)
        except Exception as exc:
            raise SecurityError(
                "AUDIT_WRITE_FAILED",
                "Failed to persist execution STARTED AuditSpan; aborting fail-closed",
                status_code=503,
            ) from exc

        ctx = ToolContext(
            trace_id=intent.trace_id,
            actor_id=intent.actor_id,
            plugin_id=intent.plugin_id,
            secrets=scoped_secrets,
        )
        try:
            raw_output = await asyncio.wait_for(
                tool.handler(intent.arguments, ctx),
                timeout=tool.timeout_sec,
            )
        except SecurityError as exc:
            safe_code = self._redactor.redact_text(
                exc.error_code,
                extra_secrets=injected_secret_values,
            )
            safe_msg = self._redactor.redact_text(
                exc.message,
                extra_secrets=injected_secret_values,
            )
            await self._audit_repo.append(
                AuditSpan.for_intent(
                    intent,
                    parent_span_id=started_span.id,
                    plane=AuditPlane.EXECUTION,
                    action="tool.execute",
                    status=AuditStatus.DENIED,
                    payload_json={
                        "jti": claims.jti,
                        "error_code": safe_code,
                        "error": safe_msg,
                    },
                )
            )
            if (
                safe_code != exc.error_code
                or safe_msg != exc.message
                or exc.__cause__ is not None
                or exc.__context__ is not None
            ):
                raise SecurityError(
                    safe_code,
                    safe_msg,
                    status_code=exc.status_code,
                ) from None
            raise
        except TimeoutError as exc:
            timeout_msg = f"Tool execution timed out after {tool.timeout_sec}s"
            await self._audit_repo.append(
                AuditSpan.for_intent(
                    intent,
                    parent_span_id=started_span.id,
                    plane=AuditPlane.EXECUTION,
                    action="tool.execute",
                    status=AuditStatus.FAILED,
                    payload_json={"jti": claims.jti, "error": timeout_msg},
                )
            )
            raise SecurityError(
                "TOOL_TIMEOUT",
                f"Tool '{intent.plugin_id}/{intent.tool_name}' timed out after {tool.timeout_sec}s",
                status_code=504,
            ) from exc
        except Exception as exc:
            raw_err = str(exc) or type(exc).__name__
            safe_err = self._redactor.redact_text(
                raw_err,
                extra_secrets=injected_secret_values,
            )
            await self._audit_repo.append(
                AuditSpan.for_intent(
                    intent,
                    parent_span_id=started_span.id,
                    plane=AuditPlane.EXECUTION,
                    action="tool.execute",
                    status=AuditStatus.FAILED,
                    payload_json={"jti": claims.jti, "error": safe_err},
                )
            )
            if (
                safe_err != raw_err
                or exc.__cause__ is not None
                or exc.__context__ is not None
            ):
                if isinstance(exc, ValueError):
                    raise ValueError(safe_err) from None
                raise RuntimeError(safe_err) from None
            raise

        redacted_output: dict[str, Any] = self._redactor.redact(
            raw_output,
            extra_secrets=injected_secret_values,
        )
        await self._audit_repo.append(
            AuditSpan.for_intent(
                intent,
                parent_span_id=started_span.id,
                plane=AuditPlane.EXECUTION,
                action="tool.execute",
                status=AuditStatus.COMPLETED,
                payload_json={"jti": claims.jti, "output": redacted_output},
            )
        )
        return redacted_output
