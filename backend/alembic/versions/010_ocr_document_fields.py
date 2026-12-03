"""Add OCR result fields to documents table (M1B-B-SYNC-14A).

Adds columns to store OCR extraction results on the document record:
- raw_text: raw OCR text
- ocr_header_json: serialized OCR header
- ocr_items_json: serialized OCR line items
- ocr_engine: OCR engine identifier
- ocr_processing_ms: OCR processing time in ms
- ocr_error: error message if OCR failed

The document `status` field is reused for OCR state (draft/uploaded/processing/ocr_done/ocr_error).
"""
from alembic import op
import sqlalchemy as sa

revision = "010_ocr_document_fields"
down_revision = "009_movements_document_fk"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("documents", sa.Column("raw_text", sa.Text(), nullable=True))
    op.add_column("documents", sa.Column("ocr_header_json", sa.Text(), nullable=True))
    op.add_column("documents", sa.Column("ocr_items_json", sa.Text(), nullable=True))
    op.add_column("documents", sa.Column("ocr_engine", sa.String(length=50), nullable=True))
    op.add_column("documents", sa.Column("ocr_processing_ms", sa.Integer(), nullable=True))
    op.add_column("documents", sa.Column("ocr_error", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("documents", "ocr_error")
    op.drop_column("documents", "ocr_processing_ms")
    op.drop_column("documents", "ocr_engine")
    op.drop_column("documents", "ocr_items_json")
    op.drop_column("documents", "ocr_header_json")
    op.drop_column("documents", "raw_text")
