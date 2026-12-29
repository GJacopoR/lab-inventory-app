"""Lotti "senza scadenza" come scelta esplicita (audit D66).

- lots.no_expiry: true = chi ha caricato la merce ha dichiarato che non ha scadenza;
- vincolo: un lotto senza scadenza non può avere una data.

Prima un lotto senza data poteva voler dire "non ha scadenza" oppure "nessuno l'ha scritta". I lotti
esistenti restano false: chi non ha la data risulta "non indicata", nessun dato viene indovinato.
Colonna con default costante: PostgreSQL non riscrive la tabella e il blocco dura un istante.

Il downgrade toglie la colonna: si perde solo la scelta "senza scadenza", non le date.
"""
from alembic import op
import sqlalchemy as sa

revision = "015_lot_no_expiry"
down_revision = "014_allergens_verification"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("lots", sa.Column("no_expiry", sa.Boolean(), nullable=False, server_default=sa.text("false")))
    op.create_check_constraint(
        "ck_lots_no_expiry_without_date", "lots", "NOT no_expiry OR expiry_date IS NULL",
    )


def downgrade() -> None:
    op.drop_constraint("ck_lots_no_expiry_without_date", "lots", type_="check")
    op.drop_column("lots", "no_expiry")
