"""Movimenti annullati invece che eliminati (audit D67, chiude D10).

- movements.created_by: chi ha registrato il movimento;
- movements.voided_at, voided_by, void_reason: annullamento con data, autore e motivo; vincolo: data e
  motivo ci sono insieme o non ci sono (l'autore può mancare se l'utente viene eliminato);
- movements.lot_id, supplier_id, document_id e lots.supplier_id passano da SET NULL a RESTRICT:
  eliminare un lotto, un fornitore o un documento non scollega più i movimenti in silenzio.

Movimenti esistenti: autore sconosciuto (NULL), nessun dato viene indovinato.

Il downgrade non cambia nessuna giacenza. Senza le colonne un movimento annullato tornerebbe valido:
prima di toglierle, per ognuno si aggiunge il movimento opposto (stesso prodotto, lotto, fornitore,
documento e quantità), con una nota che dice quale movimento annulla, quando, chi e perché. Si perde
solo chi ha registrato i movimenti.
"""
from alembic import op
import sqlalchemy as sa

revision = "016_void_movements"
down_revision = "015_lot_no_expiry"
branch_labels = None
depends_on = None

USER_COLUMNS = (
    ("created_by", "fk_movements_created_by_users"),
    ("voided_by", "fk_movements_voided_by_users"),
)
# Nomi dati dalle migrazioni 004, 005 e 009.
LINKS = (
    ("fk_movements_lot_id_lots", "movements", "lot_id", "lots"),
    ("fk_movements_supplier_id_suppliers", "movements", "supplier_id", "suppliers"),
    ("fk_movements_document_id_documents", "movements", "document_id", "documents"),
    ("fk_lots_supplier_id_suppliers", "lots", "supplier_id", "suppliers"),
)


def _recreate_links(ondelete: str) -> None:
    for name, table, column, target in LINKS:
        op.drop_constraint(name, table, type_="foreignkey")
        op.create_foreign_key(name, table, target, [column], ["id"], ondelete=ondelete)


def upgrade() -> None:
    op.add_column("movements", sa.Column("created_by", sa.Integer(), nullable=True))
    op.add_column("movements", sa.Column("voided_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("movements", sa.Column("voided_by", sa.Integer(), nullable=True))
    op.add_column("movements", sa.Column("void_reason", sa.String(length=500), nullable=True))
    for column, name in USER_COLUMNS:
        op.create_foreign_key(name, "movements", "users", [column], ["id"], ondelete="SET NULL")
    op.create_check_constraint(
        "ck_movements_void_reason", "movements", "(voided_at IS NULL) = (void_reason IS NULL)",
    )
    _recreate_links("RESTRICT")


def downgrade() -> None:
    op.execute(
        """
        INSERT INTO movements
            (product_id, supplier_id, lot_id, document_id, type, quantity, note, created_at, updated_at)
        SELECT m.product_id, m.supplier_id, m.lot_id, m.document_id,
               CASE m.type WHEN 'IN' THEN 'OUT' ELSE 'IN' END,
               m.quantity,
               left(
                   'Annullamento del movimento ' || m.id
                   || ', fatto il ' || to_char(m.voided_at AT TIME ZONE 'Europe/Rome', 'DD/MM/YYYY')
                   || COALESCE(' da ' || u.username, '') || ' - ' || m.void_reason,
                   500
               ),
               m.voided_at, now()
        FROM movements m
        LEFT JOIN users u ON u.id = m.voided_by
        WHERE m.voided_at IS NOT NULL
        ORDER BY m.id
        """
    )
    _recreate_links("SET NULL")
    op.drop_constraint("ck_movements_void_reason", "movements", type_="check")
    for column, name in USER_COLUMNS:
        op.drop_constraint(name, "movements", type_="foreignkey")
    for column in ("void_reason", "voided_by", "voided_at", "created_by"):
        op.drop_column("movements", column)
