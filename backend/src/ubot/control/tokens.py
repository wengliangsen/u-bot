from __future__ import annotations

import base64
import hashlib
import hmac
import json
import math
import time
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from pydantic import ValidationError

from ubot.control.errors import SecurityError
from ubot.control.models import ActionIntent, ExecutionTokenClaims
from ubot.db.repositories import ExecutionTokenRepository, IssuedTokenRecord


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(encoded: str) -> bytes:
    padding = "=" * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(encoded + padding)


class ExecutionTokenService:
    def __init__(
        self,
        *,
        hmac_secret: str,
        token_repo: ExecutionTokenRepository,
        default_ttl_sec: int = 60,
    ) -> None:
        self._hmac_key = hmac_secret.encode("utf-8")
        self._token_repo = token_repo
        self._default_ttl_sec = default_ttl_sec

    def mint(
        self,
        intent: ActionIntent,
        *,
        intent_sha256: str,
        ttl_sec: int | None = None,
        approval_id: str | None = None,
    ) -> tuple[str, ExecutionTokenClaims, IssuedTokenRecord]:
        now = datetime.now(UTC)
        effective_ttl = self._default_ttl_sec if ttl_sec is None else ttl_sec
        expires_at = now + timedelta(seconds=effective_ttl)
        now_sec = int(now.timestamp())
        exp_sec = math.ceil(expires_at.timestamp())
        claims = ExecutionTokenClaims(
            jti=str(uuid4()),
            intent_sha256=intent_sha256,
            actor_id=intent.actor_id,
            plugin_id=intent.plugin_id,
            tool_name=intent.tool_name,
            iat=now_sec,
            exp=exp_sec,
        )
        canonical_payload = json.dumps(
            claims.model_dump(mode="json"),
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
        ).encode("utf-8")
        payload_b64 = _b64url_encode(canonical_payload)
        sig_b64 = _b64url_encode(self._sign(payload_b64))
        token_str = f"{payload_b64}.{sig_b64}"
        record = IssuedTokenRecord(
            jti=claims.jti,
            approval_id=approval_id,
            intent_sha256=claims.intent_sha256,
            actor_id=claims.actor_id,
            plugin_id=claims.plugin_id,
            tool_name=claims.tool_name,
            expires_at=expires_at,
        )
        return token_str, claims, record

    async def issue(
        self,
        intent: ActionIntent,
        *,
        intent_sha256: str,
        ttl_sec: int | None = None,
        approval_id: str | None = None,
    ) -> tuple[str, ExecutionTokenClaims]:
        token_str, claims, record = self.mint(
            intent,
            intent_sha256=intent_sha256,
            ttl_sec=ttl_sec,
            approval_id=approval_id,
        )
        await self._token_repo.record_issued(record)
        return token_str, claims

    def verify_signature_and_claims(self, token_str: str) -> ExecutionTokenClaims:
        if not token_str.isascii():
            raise SecurityError("TOKEN_INVALID", "ExecutionToken contains non-ASCII data")
        parts = token_str.split(".")
        if len(parts) != 2 or not parts[0] or not parts[1]:
            raise SecurityError("TOKEN_INVALID", "ExecutionToken format is invalid")

        payload_b64, provided_sig_b64 = parts
        expected_sig_b64 = _b64url_encode(self._sign(payload_b64))
        if not hmac.compare_digest(expected_sig_b64, provided_sig_b64):
            raise SecurityError("TOKEN_INVALID", "ExecutionToken signature verification failed")

        try:
            payload_raw = _b64url_decode(payload_b64)
            claims = ExecutionTokenClaims.model_validate_json(payload_raw)
        except (ValueError, ValidationError) as exc:
            raise SecurityError("TOKEN_INVALID", "ExecutionToken payload is malformed") from exc

        if claims.exp <= int(time.time()):
            raise SecurityError("TOKEN_EXPIRED", "ExecutionToken has expired")

        return claims

    def _sign(self, payload_b64: str) -> bytes:
        return hmac.new(
            self._hmac_key,
            payload_b64.encode("ascii"),
            hashlib.sha256,
        ).digest()
