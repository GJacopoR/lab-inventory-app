"""Add FK movements.document_id -> documents.id (M1B-B-SYNC-13).

Links movements to existing documents without breaking changes.
document_id is optional and on delete sets NULL.
"""
from alembic import op
import sqlalchemy as sa

revision = "009_movements_document_fk"
down_revision = "008_document_files"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_foreign_key(
        "fk_movements_document_id_documents",
        "movements",
        "documents",
        ["document_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint(
        "fk_movements_document_id_documents",
        "movements",
        type_="foreignkey",
    )
