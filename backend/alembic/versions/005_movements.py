"""Movements table (M1B-B-SYNC-4).

Adds PostgreSQL source-of-truth table for stock movements.
Lots, recipes and documents remain in IndexedDB only.
"""
from alembic import op
import sqlalchemy as sa

revision = "005_movements"
down_revision = "004_lots"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "movements",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("product_id", sa.Integer(), nullable=False),
        sa.Column("supplier_id", sa.Integer(), nullable=True),
        sa.Column("lot_id", sa.Integer(), nullable=True),
        sa.Column("type", sa.String(length=10), nullable=False),
        sa.Column("quantity", sa.Float(), nullable=False),
        sa.Column("note", sa.String(length=500), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
            name="fk_movements_product_id_products",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name="fk_movements_supplier_id_suppliers",
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["lot_id"],
            ["lots.id"],
            name="fk_movements_lot_id_lots",
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_movements_product_id", "movements", ["product_id"])
    op.create_index("ix_movements_supplier_id", "movements", ["supplier_id"])
    op.create_index("ix_movements_lot_id", "movements", ["lot_id"])
    op.create_index("ix_movements_type", "movements", ["type"])
    op.create_index("ix_movements_created_at", "movements", ["created_at"])


def downgrade() -> None:
    op.drop_index("ix_movements_created_at", table_name="movements")
    op.drop_index("ix_movements_type", table_name="movements")
    op.drop_index("ix_movements_lot_id", table_name="movements")
    op.drop_index("ix_movements_supplier_id", table_name="movements")
    op.drop_index("ix_movements_product_id", table_name="movements")
    op.drop_table("movements")
