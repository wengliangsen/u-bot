from __future__ import annotations

import asyncio
import json
import math
import re
from collections.abc import Awaitable, Callable, Sequence
from datetime import UTC, date, datetime
from typing import Literal
from uuid import uuid4

import httpx
from pydantic import BaseModel, ConfigDict, Field

from ubot.config import ModelRouterSettings
from ubot.control.errors import SecurityError
from ubot.control.models import AuditPlane, AuditSpan, AuditStatus
from ubot.control.redactor import Redactor
from ubot.db.repositories import AuditSpanRepository

TOKEN_BUDGET_EXCEEDED_CODE = "TOKEN_BUDGET_EXCEEDED"
MODEL_PROVIDER_ERROR_CODE = "MODEL_PROVIDER_ERROR"
INTENT_PLANNER_MARKER = "UBOT_INTENT_PLANNER_V1"

_RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})
_UNTRUSTED_BLOCK_RE = re.compile(
    r"<untrusted_input>(.*?)</untrusted_input>",
    re.DOTALL | re.IGNORECASE,
)
_IPV4_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
_PING_TARGET_RE = re.compile(
    r"(?:ping|探测|检查连通性)\s*[:：]?\s*([A-Za-z0-9._-]+)",
    re.IGNORECASE,
)
_RESTART_SERVICE_RE = re.compile(
    r"(?:restart_demo_service|restart\s+service|restart|重启服务|重启)\s*[:：]?\s*([A-Za-z0-9._-]+)",
    re.IGNORECASE,
)


class ModelMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["system", "user", "assistant"]
    content: str


class TokenUsage(BaseModel):
    prompt_tokens: int = Field(ge=0)
    completion_tokens: int = Field(ge=0)
    total_tokens: int = Field(ge=0)


class ModelCompletion(BaseModel):
    provider: str
    model: str
    content: str
    usage: TokenUsage
    daily_tokens_used: int = Field(ge=0)
    daily_token_budget: int = Field(ge=0)


class DailyBudgetStatus(BaseModel):
    date_utc: str
    used_tokens: int = Field(ge=0)
    daily_token_budget: int = Field(ge=0)
    remaining_tokens: int = Field(ge=0)
    tripped: bool


def _estimate_text_tokens(text: str) -> int:
    if not text:
        return 1
    return max(1, math.ceil(len(text.encode("utf-8")) / 4))


def _estimate_messages_tokens(messages: Sequence[ModelMessage]) -> int:
    return sum(_estimate_text_tokens(msg.content) + 4 for msg in messages)


def _extract_untrusted_text(messages: Sequence[ModelMessage]) -> str:
    for msg in reversed(messages):
        if msg.role == "user":
            match = _UNTRUSTED_BLOCK_RE.search(msg.content)
            if match:
                return match.group(1).strip()
            return msg.content.strip()
    return ""


def _build_mock_planner_json(user_text: str) -> str:
    lowered = user_text.lower()
    if any(token in lowered for token in ("restart", "重启", "restart_demo_service")):
        svc_match = _RESTART_SERVICE_RE.search(user_text)
        service_name = svc_match.group(1) if svc_match else "demo-service"
        return json.dumps(
            {
                "plugin_id": "demo-ops",
                "tool_name": "restart_demo_service",
                "arguments": {"service_name": service_name},
            },
            ensure_ascii=False,
        )

    ip_match = _IPV4_RE.search(user_text)
    if ip_match:
        target = ip_match.group(0)
    else:
        ping_match = _PING_TARGET_RE.search(user_text)
        target = ping_match.group(1) if ping_match else "10.0.0.1"
    return json.dumps(
        {
            "plugin_id": "demo-ops",
            "tool_name": "ping_asset",
            "arguments": {"target": target},
        },
        ensure_ascii=False,
    )


class ModelRouter:
    """Decision-Plane LLM router with offline mock provider, backoff retry & daily hard budget."""

    def __init__(
        self,
        *,
        settings: ModelRouterSettings,
        audit_repo: AuditSpanRepository | None = None,
        redactor: Redactor | None = None,
        now_fn: Callable[[], datetime] | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] | None = None,
        http_transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._settings = settings
        self._audit_repo = audit_repo
        self._redactor = redactor if redactor is not None else Redactor()
        self._now_fn = now_fn if now_fn is not None else lambda: datetime.now(UTC)
        self._sleep_fn = sleep_fn if sleep_fn is not None else asyncio.sleep
        self._http_transport = http_transport
        self._lock = asyncio.Lock()
        self._usage_date: date = self._current_utc_date()
        self._used_tokens: int = 0

    def _current_utc_date(self) -> date:
        return self._now_fn().astimezone(UTC).date()

    def _sync_date_unlocked(self) -> date:
        today = self._current_utc_date()
        if today != self._usage_date:
            self._usage_date = today
            self._used_tokens = 0
        return today

    def get_budget_status(self) -> DailyBudgetStatus:
        today = self._sync_date_unlocked()
        budget = self._settings.daily_token_budget
        remaining = max(0, budget - self._used_tokens)
        return DailyBudgetStatus(
            date_utc=today.isoformat(),
            used_tokens=self._used_tokens,
            daily_token_budget=budget,
            remaining_tokens=remaining,
            tripped=self._used_tokens >= budget,
        )

    async def complete(
        self,
        messages: Sequence[ModelMessage],
        *,
        actor_id: str = "agent:orchestrator",
        trace_id: str | None = None,
        max_tokens: int = 256,
        temperature: float = 0.0,
    ) -> ModelCompletion:
        if not messages:
            raise ValueError("ModelRouter.complete requires at least one message")

        resolved_trace_id = trace_id or str(uuid4())
        estimated_prompt = _estimate_messages_tokens(messages)
        budget = self._settings.daily_token_budget

        async with self._lock:
            reserved_date = self._sync_date_unlocked()
            if (
                budget == 0
                or self._used_tokens >= budget
                or self._used_tokens + estimated_prompt > budget
            ):
                used_snapshot = self._used_tokens
                denied = True
            else:
                self._used_tokens += estimated_prompt
                used_snapshot = self._used_tokens
                denied = False

        if denied:
            await self._record_audit(
                trace_id=resolved_trace_id,
                actor_id=actor_id,
                status=AuditStatus.DENIED,
                payload_json={
                    "error_code": TOKEN_BUDGET_EXCEEDED_CODE,
                    "provider": self._settings.default_provider,
                    "model": self._settings.model,
                    "used_tokens": used_snapshot,
                    "daily_token_budget": budget,
                    "estimated_prompt_tokens": estimated_prompt,
                },
            )
            raise SecurityError(
                TOKEN_BUDGET_EXCEEDED_CODE,
                "Daily ModelRouter token budget exhausted; LLM calls are circuit-broken "
                "while deterministic tools remain operational",
                status_code=429,
                trace_id=resolved_trace_id,
            )

        try:
            if self._settings.default_provider == "mock":
                content, usage, model_name = self._complete_mock(messages, estimated_prompt)
            else:
                content, usage, model_name = await self._complete_openai_compatible(
                    messages,
                    max_tokens=max_tokens,
                    temperature=temperature,
                    estimated_prompt=estimated_prompt,
                    trace_id=resolved_trace_id,
                )
        except Exception as exc:
            async with self._lock:
                if self._sync_date_unlocked() == reserved_date:
                    self._used_tokens = max(0, self._used_tokens - estimated_prompt)
            extra_secrets = (self._settings.api_key,) if self._settings.api_key else ()
            safe_error = self._redactor.redact_text(
                str(exc) or type(exc).__name__,
                extra_secrets=extra_secrets,
            )
            await self._record_audit(
                trace_id=resolved_trace_id,
                actor_id=actor_id,
                status=AuditStatus.FAILED,
                payload_json={
                    "error_code": MODEL_PROVIDER_ERROR_CODE,
                    "provider": self._settings.default_provider,
                    "model": self._settings.model,
                    "error": safe_error,
                },
            )
            if isinstance(exc, SecurityError):
                raise SecurityError(
                    exc.error_code,
                    safe_error,
                    status_code=exc.status_code,
                    trace_id=resolved_trace_id,
                ) from None
            raise SecurityError(
                MODEL_PROVIDER_ERROR_CODE,
                safe_error,
                status_code=502,
                trace_id=resolved_trace_id,
            ) from None

        async with self._lock:
            if self._sync_date_unlocked() == reserved_date:
                delta = usage.total_tokens - estimated_prompt
                self._used_tokens = max(0, self._used_tokens + delta)
            else:
                self._used_tokens += usage.total_tokens
            used_after = self._used_tokens

        await self._record_audit(
            trace_id=resolved_trace_id,
            actor_id=actor_id,
            status=AuditStatus.COMPLETED,
            payload_json={
                "provider": self._settings.default_provider,
                "model": model_name,
                "prompt_tokens": usage.prompt_tokens,
                "completion_tokens": usage.completion_tokens,
                "total_tokens": usage.total_tokens,
                "daily_tokens_used": used_after,
                "daily_token_budget": budget,
            },
        )
        return ModelCompletion(
            provider=self._settings.default_provider,
            model=model_name,
            content=content,
            usage=usage,
            daily_tokens_used=used_after,
            daily_token_budget=budget,
        )

    def _complete_mock(
        self,
        messages: Sequence[ModelMessage],
        estimated_prompt: int,
    ) -> tuple[str, TokenUsage, str]:
        is_planner = any(
            msg.role == "system" and INTENT_PLANNER_MARKER in msg.content for msg in messages
        )
        user_text = _extract_untrusted_text(messages)
        if is_planner:
            content = _build_mock_planner_json(user_text)
        else:
            preview = user_text[:80]
            content = f"[mock:{self._settings.model}] {preview}"
        completion_tokens = _estimate_text_tokens(content)
        usage = TokenUsage(
            prompt_tokens=estimated_prompt,
            completion_tokens=completion_tokens,
            total_tokens=estimated_prompt + completion_tokens,
        )
        return content, usage, self._settings.model

    async def _complete_openai_compatible(
        self,
        messages: Sequence[ModelMessage],
        *,
        max_tokens: int,
        temperature: float,
        estimated_prompt: int,
        trace_id: str,
    ) -> tuple[str, TokenUsage, str]:
        assert self._settings.base_url is not None
        assert self._settings.api_key is not None
        endpoint = f"{self._settings.base_url.rstrip('/')}/chat/completions"
        headers = {
            "Authorization": f"Bearer {self._settings.api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": self._settings.model,
            "messages": [{"role": m.role, "content": m.content} for m in messages],
            "max_tokens": max_tokens,
            "temperature": temperature,
        }

        last_error: Exception | None = None
        async with httpx.AsyncClient(
            timeout=self._settings.timeout_sec,
            transport=self._http_transport,
        ) as client:
            for attempt in range(self._settings.max_retries + 1):
                try:
                    response = await client.post(endpoint, headers=headers, json=payload)
                except httpx.TransportError as exc:
                    last_error = exc
                    if attempt < self._settings.max_retries:
                        await self._sleep_fn(0.5 * (2**attempt))
                        continue
                    raise SecurityError(
                        MODEL_PROVIDER_ERROR_CODE,
                        f"OpenAI-compatible transport error: {exc}",
                        status_code=502,
                        trace_id=trace_id,
                    ) from None

                if response.status_code in _RETRYABLE_STATUS_CODES:
                    last_error = RuntimeError(
                        f"Upstream HTTP {response.status_code}: {response.text[:200]}"
                    )
                    if attempt < self._settings.max_retries:
                        await self._sleep_fn(0.5 * (2**attempt))
                        continue
                    raise SecurityError(
                        MODEL_PROVIDER_ERROR_CODE,
                        str(last_error),
                        status_code=502,
                        trace_id=trace_id,
                    ) from None

                if response.status_code >= 400:
                    raise SecurityError(
                        MODEL_PROVIDER_ERROR_CODE,
                        f"Upstream HTTP {response.status_code}: {response.text[:200]}",
                        status_code=502,
                        trace_id=trace_id,
                    )

                data = response.json()
                choices = data.get("choices")
                if not isinstance(choices, list) or not choices:
                    raise SecurityError(
                        MODEL_PROVIDER_ERROR_CODE,
                        "Upstream response missing choices",
                        status_code=502,
                        trace_id=trace_id,
                    )
                message = choices[0].get("message") if isinstance(choices[0], dict) else None
                content = message.get("content") if isinstance(message, dict) else None
                if not isinstance(content, str):
                    raise SecurityError(
                        MODEL_PROVIDER_ERROR_CODE,
                        "Upstream response missing message.content",
                        status_code=502,
                        trace_id=trace_id,
                    )
                raw_usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
                prompt_tokens = int(raw_usage.get("prompt_tokens", estimated_prompt))
                completion_tokens = int(
                    raw_usage.get("completion_tokens", _estimate_text_tokens(content))
                )
                total_tokens = int(
                    raw_usage.get("total_tokens", prompt_tokens + completion_tokens)
                )
                model_name = str(data.get("model") or self._settings.model)
                return (
                    content,
                    TokenUsage(
                        prompt_tokens=max(0, prompt_tokens),
                        completion_tokens=max(0, completion_tokens),
                        total_tokens=max(0, total_tokens),
                    ),
                    model_name,
                )

        raise SecurityError(
            MODEL_PROVIDER_ERROR_CODE,
            str(last_error or "Unknown upstream model error"),
            status_code=502,
            trace_id=trace_id,
        )

    async def _record_audit(
        self,
        *,
        trace_id: str,
        actor_id: str,
        status: AuditStatus,
        payload_json: dict[str, object],
    ) -> None:
        if self._audit_repo is None:
            return
        await self._audit_repo.append(
            AuditSpan(
                trace_id=trace_id,
                plane=AuditPlane.DECISION,
                action="model.complete",
                actor_id=actor_id,
                status=status,
                payload_json=payload_json,
            )
        )
