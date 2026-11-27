"""Lots table (M1B-B-SYNC-3).

Adds PostgreSQL source-of-truth table for lots.
Movements, recipes and documents remain in IndexedDB only.
"""
from alembic import op
import sqlalchemy as sa

revision = "004_lots"
down_revision = "003_suppliers_products"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "lots",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("product_id", sa.Integer(), nullable=False),
        sa.Column("supplier_id", sa.Integer(), nullable=True),
        sa.Column("quantity", sa.Float(), nullable=False, server_default="0"),
        sa.Column("expiry_date", sa.DateTime(timezone=True), nullable=True),
        sa.Column("lot_number", sa.String(length=100), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
            name="fk_lots_product_id_products",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name="fk_lots_supplier_id_suppliers",
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_lots_product_id", "lots", ["product_id"])
    op.create_index("ix_lots_supplier_id", "lots", ["supplier_id"])
    op.create_index("ix_lots_expiry_date", "lots", ["expiry_date"])
    op.create_index("ix_lots_lot_number", "lots", ["lot_number"])


def downgrade() -> None:
    op.drop_index("ix_lots_lot_number", table_name="lots")
    op.drop_index("ix_lots_expiry_date", table_name="lots")
    op.drop_index("ix_lots_supplier_id", table_name="lots")
    op.drop_index("ix_lots_product_id", table_name="lots")
    op.drop_table("lots")
