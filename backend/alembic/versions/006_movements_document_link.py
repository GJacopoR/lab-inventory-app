"""Add document_id to movements (M1B-B-SYNC-7).

Links movements to existing documents without breaking changes.
document_id is optional and has no foreign key (documents live in IndexedDB).
"""
from alembic import op
import sqlalchemy as sa

revision = "006_movements_document_link"
down_revision = "005_movements"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "movements",
        sa.Column("document_id", sa.Integer(), nullable=True, index=True),
    )


def downgrade() -> None:
    op.drop_column("movements", "document_id")
