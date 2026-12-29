"""SQLAlchemy models for M1A: users, refresh_sessions, idempotency_keys, unit_conversions."""
import enum
from datetime import date, datetime, timezone
from typing import Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


class RoleEnum(str, enum.Enum):
    LETTURA = "lettura"
    OPERATORE = "operatore"
    ADMIN = "admin"


class CapabilityEnum(str, enum.Enum):
    CAN_READ = "canRead"
    CAN_CREATE = "canCreate"
    CAN_EDIT = "canEdit"
    CAN_DELETE = "canDelete"
    CAN_ACCESS_SETTINGS = "canAccessSettings"
    CAN_PRINT_LABELS = "canPrintLabels"


ROLE_CAPABILITIES = {
    RoleEnum.LETTURA: {
        CapabilityEnum.CAN_READ,
        CapabilityEnum.CAN_PRINT_LABELS,
    },
    RoleEnum.OPERATORE: {
        CapabilityEnum.CAN_READ,
        CapabilityEnum.CAN_CREATE,
        CapabilityEnum.CAN_EDIT,
        CapabilityEnum.CAN_PRINT_LABELS,
    },
    RoleEnum.ADMIN: {
        CapabilityEnum.CAN_READ,
        CapabilityEnum.CAN_CREATE,
        CapabilityEnum.CAN_EDIT,
        CapabilityEnum.CAN_DELETE,
        CapabilityEnum.CAN_ACCESS_SETTINGS,
        CapabilityEnum.CAN_PRINT_LABELS,
    },
}


# Quantità di magazzino (PR-9, audit D08): numeric(14,3) nel DB, float in Python e nel JSON
# (asdecimal=False), così il contratto dell'API resta invariato (numeri, non stringhe).
QUANTITY_PRECISION = 14
QUANTITY_SCALE = 3
# Stati dei documenti ammessi dal vincolo ck_documents_status_valid (migrazione 012).
DOCUMENT_STATUSES = ("draft", "saved", "processing", "ocr_done", "ocr_error", "reviewed", "linked")


# Allergeni (PR-12a): i 14 del Reg. UE 1169/2011, con gli stessi codici di AllergenTag nel
# frontend (src/domain/inventoryTypes.ts). Vincolo ck_products_allergens_valid (migrazione 013).
ALLERGEN_CODES = (
    "cereals_containing_gluten", "crustaceans", "eggs", "fish", "peanuts", "soybeans", "milk",
    "nuts", "celery", "mustard", "sesame", "sulphites", "lupin", "molluscs",
)
# Valori ammessi per le preparazioni (stessi del frontend, src/domain/recipeTypes.ts).
SHELF_LIFE_PRESETS = ("3_days", "7_days", "2_years")
LABEL_DATE_TYPES = ("best_before", "use_by")
STORAGE_CONDITIONS = ("refrigerated", "dry_place")


def _in_list(column: str, values: tuple) -> str:
    return f"{column} IN (" + ", ".join(f"'{v}'" for v in values) + ")"


def _allergen_array_check(column: str) -> str:
    return f"{column} <@ ARRAY[" + ", ".join(f"'{v}'" for v in ALLERGEN_CODES) + "]::varchar[]"


def QuantityType() -> Numeric:
    return Numeric(QUANTITY_PRECISION, QUANTITY_SCALE, asdecimal=False)


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(String(100), nullable=False)
    email: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[RoleEnum] = mapped_column(String(20), nullable=False, default=RoleEnum.LETTURA)
    is_active: Mapped[bool] = mapped_column(default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    refresh_sessions: Mapped[list["RefreshSession"]] = relationship(
        "RefreshSession", back_populates="user", cascade="all, delete-orphan"
    )

    # Come nello schema della migrazione 001: vincoli UNIQUE più indici unici.
    __table_args__ = (
        UniqueConstraint("username"),
        UniqueConstraint("email"),
        Index("ix_users_username", "username", unique=True),
        Index("ix_users_email", "email", unique=True),
    )

    def get_capabilities(self) -> set[CapabilityEnum]:
        return ROLE_CAPABILITIES.get(self.role, set())


class RefreshSession(Base):
    __tablename__ = "refresh_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    user_agent: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ip: Mapped[Optional[str]] = mapped_column(String(45), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    replaced_by: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("refresh_sessions.id", ondelete="SET NULL"), nullable=True
    )

    user: Mapped[User] = relationship("User", back_populates="refresh_sessions")
    replacement: Mapped[Optional["RefreshSession"]] = relationship(
        "RefreshSession", remote_side=[id], backref="replaced_session"
    )

    __table_args__ = (
        Index("ix_refresh_sessions_user_active", "user_id", "revoked_at", postgresql_where=None),
        UniqueConstraint("token_hash"),
        Index("ix_refresh_sessions_token_hash", "token_hash", unique=True),
    )

    def is_valid(self) -> bool:
        return self.revoked_at is None and self.expires_at > utcnow()


class IdempotencyKey(Base):
    __tablename__ = "idempotency_keys"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    request_method: Mapped[str] = mapped_column(String(10), nullable=False)
    request_path: Mapped[str] = mapped_column(String(500), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    response_status: Mapped[int] = mapped_column(Integer, nullable=False)
    response_body: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    __table_args__ = (
        Index("ix_idempotency_keys_expires", "expires_at"),
    )


class UnitConversion(Base):
    __tablename__ = "unit_conversions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    from_unit: Mapped[str] = mapped_column(String(20), nullable=False)
    to_unit: Mapped[str] = mapped_column(String(20), nullable=False)
    factor: Mapped[str] = mapped_column(String(50), nullable=False)  # Stored as string for precision
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    __table_args__ = (
        UniqueConstraint("from_unit", "to_unit", name="uq_unit_conversion"),
    )


class Supplier(Base):
    """Anagrafica fornitore — fonte di verità in PostgreSQL."""
    __tablename__ = "suppliers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False, index=True)
    contact: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    products: Mapped[list["Product"]] = relationship("Product", back_populates="supplier")
    # passive_deletes="all": eliminando il fornitore l'ORM non azzera i collegamenti, decide la FK (D67).
    lots: Mapped[list["Lot"]] = relationship("Lot", back_populates="supplier", passive_deletes="all")
    movements: Mapped[list["Movement"]] = relationship("Movement", back_populates="supplier", passive_deletes="all")


class Product(Base):
    """Articolo/inventario base — fonte di verità in PostgreSQL."""
    __tablename__ = "products"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False, index=True)
    sku: Mapped[Optional[str]] = mapped_column(String(100), nullable=True, index=True)
    default_unit: Mapped[str] = mapped_column(String(20), nullable=False)
    default_supplier_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("suppliers.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # Etichette (PR-12a): nome in etichetta, allergeni e "può contenere" (codici ALLERGEN_CODES).
    label_name: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    allergens: Mapped[list[str]] = mapped_column(
        ARRAY(String(40)), nullable=False, default=list, server_default=text("'{}'")
    )
    may_contain: Mapped[list[str]] = mapped_column(
        ARRAY(String(40)), nullable=False, default=list, server_default=text("'{}'")
    )
    # Verifica degli allergeni (migrazione 014, D49): NULL = "da verificare", blocca le preparazioni.
    # Si imposta solo con POST /products/{id}/allergens/confirm e si azzera a ogni modifica.
    allergens_verified_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    allergens_verified_by: Mapped[Optional[int]] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL", name="fk_products_allergens_verified_by_users"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    supplier: Mapped[Optional["Supplier"]] = relationship("Supplier", back_populates="products")
    lots: Mapped[list["Lot"]] = relationship("Lot", back_populates="product")
    movements: Mapped[list["Movement"]] = relationship("Movement", back_populates="product")

    __table_args__ = (
        # SKU univoco quando valorizzato; NULL e stringa vuota restano ammessi più volte.
        Index(
            "uq_products_sku_not_empty",
            "sku",
            unique=True,
            postgresql_where=text("sku IS NOT NULL AND sku <> ''"),
        ),
        CheckConstraint(_allergen_array_check("allergens"), name="ck_products_allergens_valid"),
        CheckConstraint(_allergen_array_check("may_contain"), name="ck_products_may_contain_valid"),
        CheckConstraint(
            "allergens_verified_by IS NULL OR allergens_verified_at IS NOT NULL",
            name="ck_products_allergens_verified_by_with_date",
        ),
    )


class Lot(Base):
    """Lotto di magazzino — fonte di verità in PostgreSQL.

    Riferisce un prodotto obbligatorio e un fornitore opzionale. `quantity` è la quantità
    iniziale del lotto: la giacenza si ricava dal ledger dei movimenti e la quantità non è
    più modificabile dopo il primo movimento (PR-9).
    """
    __tablename__ = "lots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    product_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("products.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    supplier_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("suppliers.id", ondelete="RESTRICT"), nullable=True, index=True
    )
    quantity: Mapped[float] = mapped_column(QuantityType(), nullable=False, default=0.0)
    expiry_date: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    # Scelta esplicita "senza scadenza" (migrazione 015, D66). Senza data e false = non indicata.
    no_expiry: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    lot_number: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    product: Mapped["Product"] = relationship("Product", back_populates="lots")
    supplier: Mapped[Optional["Supplier"]] = relationship("Supplier", back_populates="lots")
    movements: Mapped[list["Movement"]] = relationship("Movement", back_populates="lot", passive_deletes="all")

    __table_args__ = (
        UniqueConstraint("product_id", "lot_number", name="uq_lots_product_id_lot_number"),
        CheckConstraint("quantity >= 0 AND quantity <> 'NaN'", name="ck_lots_quantity_non_negative"),
        CheckConstraint("NOT no_expiry OR expiry_date IS NULL", name="ck_lots_no_expiry_without_date"),
    )


class Movement(Base):
    """Movimento di magazzino — fonte di verità in PostgreSQL.

    Riferisce un prodotto obbligatorio, un fornitore e un lotto opzionali.
    I tipi minimi sono IN (entrata) e OUT (uscita).
    Non introduce calcoli automatici di giacenza.
    Un movimento non si elimina né si riscrive: si annulla (voided_at, voided_by, void_reason, D67).
    Ogni calcolo di giacenza esclude i movimenti annullati.
    """
    __tablename__ = "movements"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    product_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("products.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    supplier_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("suppliers.id", ondelete="RESTRICT"), nullable=True, index=True
    )
    lot_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("lots.id", ondelete="RESTRICT"), nullable=True, index=True
    )
    type: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    quantity: Mapped[float] = mapped_column(QuantityType(), nullable=False)
    note: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    document_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("documents.id", ondelete="RESTRICT"), nullable=True, index=True
    )
    # Chi l'ha registrato; NULL = sconosciuto (movimenti precedenti alla migrazione 016).
    created_by: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL", name="fk_movements_created_by_users"), nullable=True
    )
    voided_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    voided_by: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL", name="fk_movements_voided_by_users"), nullable=True
    )
    void_reason: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    product: Mapped["Product"] = relationship("Product", back_populates="movements")
    supplier: Mapped[Optional["Supplier"]] = relationship("Supplier", back_populates="movements")
    lot: Mapped[Optional["Lot"]] = relationship("Lot", back_populates="movements")
    document: Mapped[Optional["Document"]] = relationship(
        "Document",
        back_populates="movements",
    )

    __table_args__ = (
        CheckConstraint("quantity > 0 AND quantity <> 'NaN'", name="ck_movements_quantity_positive"),
        CheckConstraint("type IN ('IN', 'OUT')", name="ck_movements_type_in_out"),
        CheckConstraint("(voided_at IS NULL) = (void_reason IS NULL)", name="ck_movements_void_reason"),
    )


class Document(Base):
    """Documento — fonte di verità in PostgreSQL.

    Rappresenta un documento caricato nel sistema (fattura, DDT, bolla).
    """
    __tablename__ = "documents"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    # Le colonne del file sono nullable nello schema (008); gli endpoint le valorizzano sempre.
    file_name: Mapped[str] = mapped_column(String(255), nullable=False, index=True)  # nome originale del file caricato
    stored_filename: Mapped[str] = mapped_column(String(255), nullable=True)  # nome file salvato su disco
    storage_path: Mapped[str] = mapped_column(String(500), nullable=True)  # percorso relativo del file
    mime_type: Mapped[str] = mapped_column(String(100), nullable=True)  # tipo MIME del file
    file_size: Mapped[int] = mapped_column(Integer, nullable=True)  # dimensione in byte
    file_hash: Mapped[str] = mapped_column(String(64), nullable=True)  # hash SHA-256 del contenuto
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="draft", index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    # OCR result fields (populated by POST /documents/{id}/ocr)
    raw_text: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ocr_header_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ocr_items_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ocr_engine: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    ocr_processing_ms: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    ocr_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    # Review fields (populated by PUT /documents/{id}/review)
    # Original OCR values (ocr_* columns and raw_text) are never modified by review.
    reviewed_header_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    reviewed_items_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    review_version: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0", default=0)
    reviewed_by: Mapped[Optional[int]] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    reviewed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    movements: Mapped[list["Movement"]] = relationship("Movement", back_populates="document", passive_deletes="all")

    __table_args__ = (
        CheckConstraint(
            "status IN (" + ", ".join(f"'{s}'" for s in DOCUMENT_STATUSES) + ")",
            name="ck_documents_status_valid",
        ),
    )

    @property
    def has_review(self) -> bool:
        return self.reviewed_header_json is not None



class Recipe(Base):
    """Ricetta (PR-12a): resa per lotto e righe ingrediente sui prodotti del magazzino.

    Una ricetta con preparazioni non si cancella: si archivia (archived_at), per la
    tracciabilità delle etichette già stampate.
    """
    __tablename__ = "recipes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    expected_yield: Mapped[float] = mapped_column(QuantityType(), nullable=False)
    yield_unit: Mapped[str] = mapped_column(String(20), nullable=False)
    archived_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # Id della ricetta nel browser (Dexie) quando è importata dalla pagina Migrazione (PR-12c).
    legacy_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    ingredients: Mapped[list["RecipeIngredient"]] = relationship(
        "RecipeIngredient",
        back_populates="recipe",
        cascade="all, delete-orphan",
        order_by="RecipeIngredient.position",
    )

    __table_args__ = (
        # Nome univoco (senza distinguere maiuscole) tra le ricette non archiviate.
        Index(
            "uq_recipes_name_active",
            text("lower(name)"),
            unique=True,
            postgresql_where=text("archived_at IS NULL"),
        ),
        CheckConstraint("expected_yield > 0 AND expected_yield <> 'NaN'", name="ck_recipes_expected_yield_positive"),
    )


class RecipeIngredient(Base):
    """Riga ingrediente di una ricetta: un prodotto del magazzino con quantità per lotto."""
    __tablename__ = "recipe_ingredients"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    recipe_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("recipes.id", ondelete="CASCADE"), nullable=False, index=True
    )
    product_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("products.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    quantity: Mapped[float] = mapped_column(QuantityType(), nullable=False)
    unit: Mapped[str] = mapped_column(String(20), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")

    recipe: Mapped["Recipe"] = relationship("Recipe", back_populates="ingredients")
    product: Mapped["Product"] = relationship("Product")

    __table_args__ = (
        UniqueConstraint("recipe_id", "product_id", name="uq_recipe_ingredients_recipe_product"),
        CheckConstraint("quantity > 0 AND quantity <> 'NaN'", name="ck_recipe_ingredients_quantity_positive"),
    )


class RecipePreparation(Base):
    """Preparazione di una ricetta con lo snapshot immutabile dell'etichetta (PR-12a).

    `snapshot` contiene i dati dell'etichetta nella forma di RecipePreparation del frontend
    (src/domain/recipeTypes.ts): una ristampa produce sempre la stessa etichetta. Una
    preparazione non si cancella né si modifica: si annulla (voided_at, void_reason).
    """
    __tablename__ = "recipe_preparations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    recipe_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("recipes.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    lot_code: Mapped[str] = mapped_column(String(40), nullable=False, unique=True)
    produced_at: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    produced_quantity: Mapped[float] = mapped_column(QuantityType(), nullable=False)
    produced_unit: Mapped[str] = mapped_column(String(20), nullable=False)
    net_quantity_label: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    shelf_life_preset: Mapped[str] = mapped_column(String(20), nullable=False)
    date_type: Mapped[str] = mapped_column(String(20), nullable=False)
    storage_condition: Mapped[str] = mapped_column(String(20), nullable=False)
    expires_at: Mapped[date] = mapped_column(Date, nullable=False)
    operator_user_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    operator_name: Mapped[str] = mapped_column(String(200), nullable=False, default="", server_default="")
    plant_code: Mapped[str] = mapped_column(String(50), nullable=False, default="", server_default="")
    snapshot: Mapped[dict] = mapped_column(JSONB, nullable=False)
    voided_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    void_reason: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    voided_by: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    legacy_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    recipe: Mapped["Recipe"] = relationship("Recipe")

    __table_args__ = (
        CheckConstraint("produced_quantity > 0 AND produced_quantity <> 'NaN'", name="ck_recipe_preparations_quantity_positive"),
        CheckConstraint(_in_list("shelf_life_preset", SHELF_LIFE_PRESETS), name="ck_recipe_preparations_shelf_life"),
        CheckConstraint(_in_list("date_type", LABEL_DATE_TYPES), name="ck_recipe_preparations_date_type"),
        CheckConstraint(_in_list("storage_condition", STORAGE_CONDITIONS), name="ck_recipe_preparations_storage"),
        CheckConstraint("(voided_at IS NULL) = (void_reason IS NULL)", name="ck_recipe_preparations_void_reason"),
    )


class PreparationLot(Base):
    """Lotto di un ingrediente usato in una preparazione (migrazione 017, D69).

    Solo tracciabilità: nessuna quantità, nessun movimento, le giacenze non cambiano. Una riga non si
    cancella né si riscrive: una correzione la segna come tolta (removed_at) e ne aggiunge un'altra.
    """
    __tablename__ = "preparation_lots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    preparation_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("recipe_preparations.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    product_id: Mapped[int] = mapped_column(Integer, ForeignKey("products.id", ondelete="RESTRICT"), nullable=False)
    lot_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("lots.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    # Numero del lotto quando è stato indicato: dal Catalogo si può correggere dopo.
    lot_number: Mapped[str] = mapped_column(String(100), nullable=False)
    added_by: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    removed_by: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    removed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        Index(
            "uq_preparation_lots_active", "preparation_id", "lot_id", unique=True,
            postgresql_where=text("removed_at IS NULL"),
        ),
        CheckConstraint(
            "removed_by IS NULL OR removed_at IS NOT NULL", name="ck_preparation_lots_removed_by_with_date"
        ),
    )


class LotCodeCounter(Base):
    """Numerazione giornaliera dei codici lotto delle preparazioni (PR-12a, Q-R4)."""
    __tablename__ = "lot_code_counters"

    day: Mapped[date] = mapped_column(Date, primary_key=True)
    last_value: Mapped[int] = mapped_column(Integer, nullable=False)
