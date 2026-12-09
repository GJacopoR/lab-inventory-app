"""Ricette, preparazioni ed etichette su PostgreSQL (PR-12a, design docs/design/recipes-labels-backend.md).

- products: label_name, allergens e may_contain (codici dei 14 allergeni UE, vincolo sui valori);
- recipes: ricette con resa, archiviazione e nome univoco tra le non archiviate;
- recipe_ingredients: righe sui prodotti del magazzino (FK RESTRICT verso products);
- recipe_preparations: preparazioni con codice lotto univoco e snapshot immutabile (jsonb)
  dell'etichetta, annullabili ma non cancellabili;
- lot_code_counters: numerazione giornaliera dei codici lotto.

Solo tabelle e colonne nuove (le colonne nuove di products hanno un default): nessun dato
esistente viene toccato. Il downgrade elimina tabelle e colonne, e con esse i dati inseriti dopo
l'upgrade (ricette, preparazioni, allergeni): prima di un downgrade su dati reali serve un backup.
Gli elenchi dei valori sono una copia congelata di quelli di app/models.py.
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "013_recipes_labels"
down_revision = "012_db_constraints"
branch_labels = None
depends_on = None

ALLERGEN_CODES = (
    "cereals_containing_gluten", "crustaceans", "eggs", "fish", "peanuts", "soybeans", "milk",
    "nuts", "celery", "mustard", "sesame", "sulphites", "lupin", "molluscs",
)
SHELF_LIFE_PRESETS = ("3_days", "7_days", "2_years")
LABEL_DATE_TYPES = ("best_before", "use_by")
STORAGE_CONDITIONS = ("refrigerated", "dry_place")


def _in_list(column, values):
    return f"{column} IN (" + ", ".join(f"'{v}'" for v in values) + ")"


def _allergen_array_check(column):
    return f"{column} <@ ARRAY[" + ", ".join(f"'{v}'" for v in ALLERGEN_CODES) + "]::varchar[]"


def _quantity():
    return sa.Numeric(14, 3)


def upgrade() -> None:
    op.add_column("products", sa.Column("label_name", sa.String(200), nullable=True))
    op.add_column(
        "products",
        sa.Column("allergens", postgresql.ARRAY(sa.String(40)), nullable=False, server_default=sa.text("'{}'")),
    )
    op.add_column(
        "products",
        sa.Column("may_contain", postgresql.ARRAY(sa.String(40)), nullable=False, server_default=sa.text("'{}'")),
    )
    op.create_check_constraint("ck_products_allergens_valid", "products", _allergen_array_check("allergens"))
    op.create_check_constraint("ck_products_may_contain_valid", "products", _allergen_array_check("may_contain"))

    op.create_table(
        "recipes",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("expected_yield", _quantity(), nullable=False),
        sa.Column("yield_unit", sa.String(20), nullable=False),
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("legacy_id", sa.String(64), nullable=True, unique=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("expected_yield > 0 AND expected_yield <> 'NaN'", name="ck_recipes_expected_yield_positive"),
    )
    op.create_index(
        "uq_recipes_name_active", "recipes", [sa.text("lower(name)")], unique=True,
        postgresql_where=sa.text("archived_at IS NULL"),
    )

    op.create_table(
        "recipe_ingredients",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("recipe_id", sa.Integer(), sa.ForeignKey("recipes.id", ondelete="CASCADE"), nullable=False),
        sa.Column("product_id", sa.Integer(), sa.ForeignKey("products.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("quantity", _quantity(), nullable=False),
        sa.Column("unit", sa.String(20), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        sa.UniqueConstraint("recipe_id", "product_id", name="uq_recipe_ingredients_recipe_product"),
        sa.CheckConstraint("quantity > 0 AND quantity <> 'NaN'", name="ck_recipe_ingredients_quantity_positive"),
    )
    op.create_index("ix_recipe_ingredients_recipe_id", "recipe_ingredients", ["recipe_id"])
    op.create_index("ix_recipe_ingredients_product_id", "recipe_ingredients", ["product_id"])

    op.create_table(
        "recipe_preparations",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("recipe_id", sa.Integer(), sa.ForeignKey("recipes.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("lot_code", sa.String(40), nullable=False, unique=True),
        sa.Column("produced_at", sa.Date(), nullable=False),
        sa.Column("produced_quantity", _quantity(), nullable=False),
        sa.Column("produced_unit", sa.String(20), nullable=False),
        sa.Column("net_quantity_label", sa.String(100), nullable=True),
        sa.Column("shelf_life_preset", sa.String(20), nullable=False),
        sa.Column("date_type", sa.String(20), nullable=False),
        sa.Column("storage_condition", sa.String(20), nullable=False),
        sa.Column("expires_at", sa.Date(), nullable=False),
        sa.Column("operator_user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("operator_name", sa.String(200), nullable=False, server_default=""),
        sa.Column("plant_code", sa.String(50), nullable=False, server_default=""),
        sa.Column("snapshot", postgresql.JSONB(), nullable=False),
        sa.Column("voided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("void_reason", sa.String(500), nullable=True),
        sa.Column("voided_by", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("legacy_id", sa.String(64), nullable=True, unique=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "produced_quantity > 0 AND produced_quantity <> 'NaN'", name="ck_recipe_preparations_quantity_positive"
        ),
        sa.CheckConstraint(_in_list("shelf_life_preset", SHELF_LIFE_PRESETS), name="ck_recipe_preparations_shelf_life"),
        sa.CheckConstraint(_in_list("date_type", LABEL_DATE_TYPES), name="ck_recipe_preparations_date_type"),
        sa.CheckConstraint(_in_list("storage_condition", STORAGE_CONDITIONS), name="ck_recipe_preparations_storage"),
        sa.CheckConstraint("(voided_at IS NULL) = (void_reason IS NULL)", name="ck_recipe_preparations_void_reason"),
    )
    op.create_index("ix_recipe_preparations_recipe_id", "recipe_preparations", ["recipe_id"])
    op.create_index("ix_recipe_preparations_produced_at", "recipe_preparations", ["produced_at"])

    op.create_table(
        "lot_code_counters",
        sa.Column("day", sa.Date(), primary_key=True),
        sa.Column("last_value", sa.Integer(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("lot_code_counters")
    op.drop_index("ix_recipe_preparations_produced_at", table_name="recipe_preparations")
    op.drop_index("ix_recipe_preparations_recipe_id", table_name="recipe_preparations")
    op.drop_table("recipe_preparations")
    op.drop_index("ix_recipe_ingredients_product_id", table_name="recipe_ingredients")
    op.drop_index("ix_recipe_ingredients_recipe_id", table_name="recipe_ingredients")
    op.drop_table("recipe_ingredients")
    op.drop_index("uq_recipes_name_active", table_name="recipes")
    op.drop_table("recipes")
    op.drop_constraint("ck_products_may_contain_valid", "products", type_="check")
    op.drop_constraint("ck_products_allergens_valid", "products", type_="check")
    op.drop_column("products", "may_contain")
    op.drop_column("products", "allergens")
    op.drop_column("products", "label_name")
