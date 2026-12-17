"""Add approvals table and link execution_tokens.approval_id.

Revision ID: 0002_m0_approvals
Revises: 0001_m0_base_tables
Create Date: 2026-12-17
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0002_m0_approvals"
down_revision: str | None = "0001_m0_base_tables"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def upgrade() -> None:
    op.create_table(
        "approvals",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("trace_id", sa.String(length=36), nullable=False),
        sa.Column("intent_id", sa.String(length=36), nullable=False),
        sa.Column("intent_sha256", sa.String(length=64), nullable=False),
        sa.Column("actor_id", sa.String(length=128), nullable=False),
        sa.Column("plugin_id", sa.String(length=64), nullable=False),
        sa.Column("tool_name", sa.String(length=128), nullable=False),
        sa.Column(
            "arguments_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.Column("risk_level", sa.String(length=32), nullable=False),
        sa.Column("risk_summary", sa.Text(), nullable=True),
        sa.Column("status", sa.String(length=24), nullable=False),
        sa.Column("approved_by", sa.String(length=128), nullable=True),
        sa.Column("reject_reason", sa.Text(), nullable=True),
        sa.Column("window_start", sa.DateTime(timezone=True), nullable=True),
        sa.Column("window_end", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_approvals_status_created",
        "approvals",
        ["status", "created_at"],
        unique=False,
    )
    op.create_index("ix_approvals_trace_id", "approvals", ["trace_id"], unique=False)
    op.create_foreign_key(
        "fk_execution_tokens_approval_id",
        "execution_tokens",
        "approvals",
        ["approval_id"],
        ["id"],
    )


def downgrade() -> None:
    op.drop_constraint(
        "fk_execution_tokens_approval_id",
        "execution_tokens",
        type_="foreignkey",
    )
    op.execute(
        sa.text("UPDATE execution_tokens SET approval_id = NULL WHERE approval_id IS NOT NULL")
    )
    op.drop_index("ix_approvals_trace_id", table_name="approvals")
    op.drop_index("ix_approvals_status_created", table_name="approvals")
    op.drop_table("approvals")
