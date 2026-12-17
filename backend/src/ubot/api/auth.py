from __future__ import annotations

import time
from collections.abc import Callable
from typing import Annotated

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel

from ubot.container import AppContainer, get_container
from ubot.control.errors import SecurityError
from ubot.control.models import ActorRole, UserRecord

_PASSWORD_HASHER = PasswordHasher()
_BEARER_SCHEME = HTTPBearer(auto_error=False)
_ROLE_RANK: dict[ActorRole, int] = {
    ActorRole.VIEWER: 1,
    ActorRole.OPERATOR: 2,
    ActorRole.ADMIN: 3,
}


class Actor(BaseModel):
    user_id: str
    username: str
    actor_id: str
    role: ActorRole


def hash_password(plain_password: str) -> str:
    return _PASSWORD_HASHER.hash(plain_password)


def verify_password(password_hash: str, plain_password: str) -> bool:
    try:
        return _PASSWORD_HASHER.verify(password_hash, plain_password)
    except (VerifyMismatchError, InvalidHashError):
        return False


def create_access_token(
    user: UserRecord,
    *,
    jwt_secret: str,
    ttl_sec: int,
) -> str:
    now_sec = int(time.time())
    payload = {
        "sub": user.id,
        "username": user.username,
        "actor_id": user.actor_id,
        "role": user.role.value,
        "iat": now_sec,
        "exp": now_sec + ttl_sec,
    }
    return jwt.encode(payload, jwt_secret, algorithm="HS256")


def decode_access_token(token: str, *, jwt_secret: str) -> Actor:
    try:
        payload = jwt.decode(
            token,
            jwt_secret,
            algorithms=["HS256"],
            options={"require": ["exp", "sub", "username", "actor_id", "role"]},
        )
        return Actor(
            user_id=str(payload["sub"]),
            username=str(payload["username"]),
            actor_id=str(payload["actor_id"]),
            role=ActorRole(str(payload["role"])),
        )
    except (jwt.PyJWTError, KeyError, ValueError) as exc:
        raise SecurityError(
            "UNAUTHORIZED",
            "Invalid or expired authentication token",
            status_code=401,
        ) from exc


async def get_current_actor(
    container: Annotated[AppContainer, Depends(get_container)],
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_BEARER_SCHEME)],
) -> Actor:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise SecurityError(
            "UNAUTHORIZED",
            "Missing Bearer authentication token",
            status_code=401,
        )
    token_actor = decode_access_token(
        credentials.credentials,
        jwt_secret=container.settings.jwt_secret,
    )
    user = await container.user_repo.get_by_id(token_actor.user_id)
    if (
        user is None
        or not user.is_active
        or user.username != token_actor.username
        or user.actor_id != token_actor.actor_id
    ):
        raise SecurityError(
            "UNAUTHORIZED",
            "User account is inactive or no longer valid",
            status_code=401,
        )
    return Actor(
        user_id=user.id,
        username=user.username,
        actor_id=user.actor_id,
        role=user.role,
    )


def require_role(min_role: ActorRole) -> Callable[[Actor], Actor]:
    def _checker(actor: Annotated[Actor, Depends(get_current_actor)]) -> Actor:
        if _ROLE_RANK[actor.role] < _ROLE_RANK[min_role]:
            raise SecurityError(
                "RBAC_DENIED",
                f"Role '{actor.role.value}' requires at least '{min_role.value}'",
                status_code=403,
            )
        return actor

    return _checker
