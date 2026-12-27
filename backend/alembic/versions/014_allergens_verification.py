"""Verifica degli allergeni dei prodotti (audit D49).

- products.allergens_verified_at: data della conferma; NULL = "da verificare";
- products.allergens_verified_by: utente che ha confermato (SET NULL se l'utente viene eliminato);
- vincolo: un autore senza data non ha senso.

Prodotti esistenti: tutti "da verificare", anche quelli con allergeni già compilati, perché non si
sa se il loro elenco è completo. Finché non vengono confermati non si creano nuove preparazioni con
quei prodotti. Solo colonne nuove e nullable: nessun dato viene letto o riscritto e il blocco
della tabella dura un istante.

Il downgrade toglie le due colonne: si perdono solo le conferme (chi e quando), non gli allergeni.
Un nuovo upgrade riparte quindi con tutti i prodotti da verificare.
"""
from alembic import op
import sqlalchemy as sa

revision = "014_allergens_verification"
down_revision = "013_recipes_labels"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("products", sa.Column("allergens_verified_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("products", sa.Column("allergens_verified_by", sa.Integer(), nullable=True))
    op.create_foreign_key(
        "fk_products_allergens_verified_by_users", "products", "users",
        ["allergens_verified_by"], ["id"], ondelete="SET NULL",
    )
    op.create_check_constraint(
        "ck_products_allergens_verified_by_with_date", "products",
        "allergens_verified_by IS NULL OR allergens_verified_at IS NOT NULL",
    )


def downgrade() -> None:
    op.drop_constraint("ck_products_allergens_verified_by_with_date", "products", type_="check")
    op.drop_constraint("fk_products_allergens_verified_by_users", "products", type_="foreignkey")
    op.drop_column("products", "allergens_verified_by")
    op.drop_column("products", "allergens_verified_at")
