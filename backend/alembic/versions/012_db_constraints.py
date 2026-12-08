"""Vincoli DB su lotti, movimenti, prodotti e documenti; quantità Numeric(14,3) (PR-9, audit D08).

Prima di qualunque DDL la migrazione conta le righe che violerebbero i vincoli. Se ne trova,
si ferma con un messaggio (conteggi per vincolo) e non modifica nulla: su PostgreSQL il DDL è
transazionale e il DB resta alla revisione 011. La migrazione non corregge né cancella dati.
Lo stesso controllo, con id di esempio, è `python -m app.cli check-data` (npm run e2e:db:check).

Vincoli aggiunti:
- UNIQUE (product_id, lot_number) su lots (lot_number è già NOT NULL);
- UNIQUE parziale su products.sku quando sku non è NULL né vuoto;
- CHECK movements.quantity > 0, movements.type IN ('IN','OUT'), lots.quantity >= 0;
- CHECK documents.status nell'insieme degli stati usati dal backend;
- lots.quantity e movements.quantity da double precision a numeric(14,3).

Le query di controllo sono una copia congelata di quelle di app/data_checks.py: la migrazione
non importa codice applicativo, che può cambiare nelle revisioni successive.
"""
from alembic import op
import sqlalchemy as sa

revision = "012_db_constraints"
down_revision = "011_review_document_fields"
branch_labels = None
depends_on = None

DOCUMENT_STATUSES = ("draft", "saved", "processing", "ocr_done", "ocr_error", "reviewed", "linked")
_STATUS_LIST = ", ".join(f"'{s}'" for s in DOCUMENT_STATUSES)
_LIMIT = 10 ** 11


def _decimals(col: str) -> str:
    return (
        f"(CASE WHEN abs({col}::float8) < {_LIMIT} "
        f"THEN {col}::numeric <> round({col}::numeric, 3) ELSE false END)"
    )


def _out_of_range(col: str) -> str:
    return f"(abs({col}::float8) >= {_LIMIT} OR {col}::float8 = 'NaN'::float8)"


PRECHECKS = (
    ("lots_duplicate_product_lot_number",
     "SELECT count(*) FROM (SELECT 1 FROM lots GROUP BY product_id, lot_number HAVING count(*) > 1) v"),
    ("products_duplicate_sku",
     "SELECT count(*) FROM (SELECT 1 FROM products WHERE sku IS NOT NULL AND sku <> '' "
     "GROUP BY sku HAVING count(*) > 1) v"),
    ("movements_quantity_not_positive", "SELECT count(*) FROM movements WHERE quantity <= 0"),
    ("movements_type_invalid", "SELECT count(*) FROM movements WHERE type NOT IN ('IN', 'OUT')"),
    ("lots_quantity_negative", "SELECT count(*) FROM lots WHERE quantity < 0"),
    ("lots_quantity_too_many_decimals", f"SELECT count(*) FROM lots WHERE {_decimals('quantity')}"),
    ("movements_quantity_too_many_decimals", f"SELECT count(*) FROM movements WHERE {_decimals('quantity')}"),
    ("lots_quantity_out_of_range", f"SELECT count(*) FROM lots WHERE {_out_of_range('quantity')}"),
    ("movements_quantity_out_of_range", f"SELECT count(*) FROM movements WHERE {_out_of_range('quantity')}"),
    ("documents_status_invalid", f"SELECT count(*) FROM documents WHERE status NOT IN ({_STATUS_LIST})"),
)


class DataViolationError(RuntimeError):
    """Dati esistenti incompatibili con i vincoli della 012: nessuna modifica applicata."""


def _precheck() -> None:
    bind = op.get_bind()
    found = []
    for key, sql in PRECHECKS:
        count = bind.execute(sa.text(sql)).scalar_one()
        if count:
            found.append(f"{key}={count}")
    if found:
        raise DataViolationError(
            "Migrazione 012 interrotta: dati esistenti violano i nuovi vincoli ("
            + ", ".join(found)
            + "). Nessuna modifica applicata, il database resta alla revisione 011. "
            "Elenco con id di esempio: python -m app.cli check-data. Correggere i dati e rilanciare."
        )


def upgrade() -> None:
    _precheck()

    op.alter_column(
        "lots", "quantity",
        type_=sa.Numeric(14, 3), existing_type=sa.Float(), existing_nullable=False,
        postgresql_using="quantity::numeric(14,3)",
    )
    op.alter_column(
        "movements", "quantity",
        type_=sa.Numeric(14, 3), existing_type=sa.Float(), existing_nullable=False,
        postgresql_using="quantity::numeric(14,3)",
    )

    op.create_unique_constraint("uq_lots_product_id_lot_number", "lots", ["product_id", "lot_number"])
    op.create_index(
        "uq_products_sku_not_empty", "products", ["sku"], unique=True,
        postgresql_where=sa.text("sku IS NOT NULL AND sku <> ''"),
    )
    op.create_check_constraint("ck_lots_quantity_non_negative", "lots", "quantity >= 0 AND quantity <> 'NaN'")
    op.create_check_constraint("ck_movements_quantity_positive", "movements", "quantity > 0 AND quantity <> 'NaN'")
    op.create_check_constraint("ck_movements_type_in_out", "movements", "type IN ('IN', 'OUT')")
    op.create_check_constraint("ck_documents_status_valid", "documents", f"status IN ({_STATUS_LIST})")


def downgrade() -> None:
    op.drop_constraint("ck_documents_status_valid", "documents", type_="check")
    op.drop_constraint("ck_movements_type_in_out", "movements", type_="check")
    op.drop_constraint("ck_movements_quantity_positive", "movements", type_="check")
    op.drop_constraint("ck_lots_quantity_non_negative", "lots", type_="check")
    op.drop_index("uq_products_sku_not_empty", table_name="products")
    op.drop_constraint("uq_lots_product_id_lot_number", "lots", type_="unique")
    op.alter_column(
        "movements", "quantity",
        type_=sa.Float(), existing_type=sa.Numeric(14, 3), existing_nullable=False,
        postgresql_using="quantity::double precision",
    )
    op.alter_column(
        "lots", "quantity",
        type_=sa.Float(), existing_type=sa.Numeric(14, 3), existing_nullable=False,
        postgresql_using="quantity::double precision",
    )
