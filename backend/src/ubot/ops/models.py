from __future__ import annotations

from datetime import UTC, datetime
from enum import StrEnum
from typing import Any
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from ubot.control.models import validate_pg_json_value


class AssetTier(StrEnum):
    P0 = "P0"
    P1 = "P1"
    P2 = "P2"


class IncidentStatus(StrEnum):
    OPEN = "OPEN"
    ACK = "ACK"
    RESOLVED = "RESOLVED"


class AssetRecord(BaseModel):
    """Minimal Mini-CMDB asset & parent-child topology record (M0 base schema)."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(default_factory=lambda: str(uuid4()), min_length=1, max_length=36)
    name: str = Field(min_length=1, max_length=128)
    asset_type: str = Field(min_length=1, max_length=64)
    ip_address: str | None = Field(default=None, max_length=64)
    zone: str = Field(min_length=1, max_length=64)
    tier: AssetTier = AssetTier.P2
    parent_asset_id: str | None = Field(default=None, max_length=36)
    secret_ref: str | None = Field(default=None, max_length=128)
    meta_json: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))

    @field_validator(
        "id",
        "name",
        "asset_type",
        "ip_address",
        "zone",
        "parent_asset_id",
        "secret_ref",
        "meta_json",
    )
    @classmethod
    def _validate_pg_safe(cls, value: Any) -> Any:
        return validate_pg_json_value(value)

    @model_validator(mode="after")
    def _validate_no_self_parent(self) -> AssetRecord:
        if self.parent_asset_id is not None and self.parent_asset_id == self.id:
            raise ValueError("parent_asset_id must not equal id")
        return self


class IncidentRecord(BaseModel):
    """Minimal Incident Hub event record (M0 base schema)."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(default_factory=lambda: str(uuid4()), min_length=1, max_length=36)
    asset_id: str | None = Field(default=None, max_length=36)
    title: str = Field(min_length=1, max_length=256)
    severity: str = Field(min_length=1, max_length=16)
    status: IncidentStatus = IncidentStatus.OPEN
    summary: str | None = None
    trace_id: str | None = Field(default=None, max_length=36)
    opened_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    resolved_at: datetime | None = None

    @field_validator("id", "asset_id", "title", "severity", "summary", "trace_id")
    @classmethod
    def _validate_pg_safe(cls, value: Any) -> Any:
        return validate_pg_json_value(value)
