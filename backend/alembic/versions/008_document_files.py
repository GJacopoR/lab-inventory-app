"""Add document file fields (M1B-B-SYNC-13).

Adds columns to the documents table for backend-first file upload support:
- stored_filename: name of file saved on disk
- storage_path: relative path to stored file
- mime_type: MIME type of the file
- file_size: size in bytes
- file_hash: SHA-256 hash of file content
"""
from alembic import op
import sqlalchemy as sa

revision = "008_document_files"
down_revision = "007_documents"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "documents",
        sa.Column("stored_filename", sa.String(length=255), nullable=True),
    )
    op.add_column(
        "documents",
        sa.Column("storage_path", sa.String(length=500), nullable=True),
    )
    op.add_column(
        "documents",
        sa.Column("mime_type", sa.String(length=100), nullable=True),
    )
    op.add_column(
        "documents",
        sa.Column("file_size", sa.Integer(), nullable=True),
    )
    op.add_column(
        "documents",
        sa.Column("file_hash", sa.String(length=64), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("documents", "file_hash")
    op.drop_column("documents", "file_size")
    op.drop_column("documents", "mime_type")
    op.drop_column("documents", "storage_path")
    op.drop_column("documents", "stored_filename")
