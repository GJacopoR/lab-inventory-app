"""Add review fields to documents table (M1B-B-SYNC-14B).

Adds columns to store the operator review of OCR extraction:
- reviewed_header_json: reviewed header (serialized JSON)
- reviewed_items_json: reviewed line items (serialized JSON)
- review_version: optimistic lock counter, starts at 0
- reviewed_by: FK to users.id (who performed the review), SET NULL on delete
- reviewed_at: timestamp of the last review

The original OCR values (raw_text, ocr_* columns) are never modified by review.
"""
from alembic import op
import sqlalchemy as sa

revision = "011_review_document_fields"
down_revision = "010_ocr_document_fields"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "documents",
        sa.Column("reviewed_header_json", sa.Text(), nullable=True),
    )
    op.add_column(
        "documents",
        sa.Column("reviewed_items_json", sa.Text(), nullable=True),
    )
    op.add_column(
        "documents",
        sa.Column(
            "review_version",
            sa.Integer(),
            nullable=False,
            server_default="0",
        ),
    )
    op.add_column(
        "documents",
        sa.Column(
            "reviewed_by",
            sa.Integer(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.add_column(
        "documents",
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("documents", "reviewed_at")
    op.drop_column("documents", "reviewed_by")
    op.drop_column("documents", "review_version")
    op.drop_column("documents", "reviewed_items_json")
    op.drop_column("documents", "reviewed_header_json")
