"""Future tables: idempotency_keys, unit_conversions (not used in M1A)

Revision ID: 002_future_tables
Revises: 001_initial_auth
Create Date: 2026-10-13
"""
from alembic import op
import sqlalchemy as sa

revision = "002_future_tables"
down_revision = "001_initial_auth"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Idempotency keys table (for future idempotency middleware)
    op.create_table(
        "idempotency_keys",
        sa.Column("key", sa.String(length=64), nullable=False),
        sa.Column("request_method", sa.String(length=10), nullable=False),
        sa.Column("request_path", sa.String(length=500), nullable=False),
        sa.Column("request_hash", sa.String(length=64), nullable=False),
        sa.Column("response_status", sa.Integer(), nullable=False),
        sa.Column("response_body", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("key"),
    )
    op.create_index("ix_idempotency_keys_expires", "idempotency_keys", ["expires_at"])

    # Unit conversions table (for future unit conversion feature)
    op.create_table(
        "unit_conversions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("from_unit", sa.String(length=20), nullable=False),
        sa.Column("to_unit", sa.String(length=20), nullable=False),
        sa.Column("factor", sa.String(length=50), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("from_unit", "to_unit", name="uq_unit_conversion"),
    )


def downgrade() -> None:
    op.drop_table("unit_conversions")
    op.drop_index("ix_idempotency_keys_expires", table_name="idempotency_keys")
    op.drop_table("idempotency_keys")