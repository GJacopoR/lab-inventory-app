"""Lotti degli ingredienti usati nelle preparazioni (audit D69).

- preparation_lots: per ogni preparazione, quali lotti di magazzino sono stati usati, con il numero
  che il lotto aveva in quel momento, chi l'ha indicato e quando;
- le righe non si cancellano né si riscrivono: una correzione segna la riga come tolta (removed_at,
  removed_by) e ne aggiunge un'altra. Lo stesso lotto è attivo una volta sola per preparazione.

Nessuna quantità: indicare un lotto non scarica il magazzino. Le preparazioni esistenti restano senza
lotti, nessun dato viene indovinato.

Il downgrade non perde quello che è stato registrato: prima di togliere la tabella le righe di ogni
preparazione, anche quelle tolte, si copiano nel suo snapshot sotto "ingredientLots", che la versione
precedente ignora (l'etichetta stampata è la stessa). L'upgrade le rimette nella tabella e toglie la
chiave: restano fuori solo le righe di lotti eliminati nel frattempo.
"""
from alembic import op
import sqlalchemy as sa

revision = "017_preparation_lots"
down_revision = "016_void_movements"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "preparation_lots",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "preparation_id", sa.Integer(), sa.ForeignKey("recipe_preparations.id", ondelete="RESTRICT"), nullable=False
        ),
        sa.Column("product_id", sa.Integer(), sa.ForeignKey("products.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("lot_id", sa.Integer(), sa.ForeignKey("lots.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("lot_number", sa.String(100), nullable=False),
        sa.Column("added_by", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("added_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("removed_by", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("removed_by IS NULL OR removed_at IS NOT NULL", name="ck_preparation_lots_removed_by_with_date"),
    )
    op.create_index("ix_preparation_lots_preparation_id", "preparation_lots", ["preparation_id"])
    op.create_index("ix_preparation_lots_lot_id", "preparation_lots", ["lot_id"])
    op.create_index(
        "uq_preparation_lots_active", "preparation_lots", ["preparation_id", "lot_id"], unique=True,
        postgresql_where=sa.text("removed_at IS NULL"),
    )
    # Righe messe da parte da un downgrade. Un utente eliminato nel frattempo diventa NULL.
    op.execute(
        """
        INSERT INTO preparation_lots
            (preparation_id, product_id, lot_id, lot_number, added_by, added_at, removed_by, removed_at)
        SELECT p.id, product.id, lot.id, r.lot_number, adder.id, r.added_at, remover.id, r.removed_at
        FROM recipe_preparations p
        CROSS JOIN LATERAL jsonb_to_recordset(p.snapshot -> 'ingredientLots') AS r(
            id integer, product_id integer, lot_id integer, lot_number text,
            added_by integer, added_at timestamptz, removed_by integer, removed_at timestamptz
        )
        JOIN products product ON product.id = r.product_id
        JOIN lots lot ON lot.id = r.lot_id
        LEFT JOIN users adder ON adder.id = r.added_by
        LEFT JOIN users remover ON remover.id = r.removed_by
        ORDER BY r.id
        """
    )
    op.execute(
        "UPDATE recipe_preparations SET snapshot = snapshot - 'ingredientLots' "
        "WHERE jsonb_exists(snapshot, 'ingredientLots')"
    )


def downgrade() -> None:
    op.execute(
        """
        UPDATE recipe_preparations p
        SET snapshot = p.snapshot || jsonb_build_object('ingredientLots', kept.lots)
        FROM (
            SELECT preparation_id, jsonb_agg(to_jsonb(l) ORDER BY l.id) AS lots
            FROM preparation_lots l
            GROUP BY preparation_id
        ) kept
        WHERE kept.preparation_id = p.id
        """
    )
    op.drop_table("preparation_lots")
