"""SQLAlchemy models for M1A: users, refresh_sessions, idempotency_keys, unit_conversions."""
import enum
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import (
    BigInteger,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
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


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(String(100), unique=True, nullable=False, index=True)
    email: Mapped[Optional[str]] = mapped_column(String(255), unique=True, nullable=True)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[RoleEnum] = mapped_column(String(20), nullable=False, default=RoleEnum.LETTURA)
    is_active: Mapped[bool] = mapped_column(default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    refresh_sessions: Mapped[list["RefreshSession"]] = relationship(
        "RefreshSession", back_populates="user", cascade="all, delete-orphan"
    )

    def get_capabilities(self) -> set[CapabilityEnum]:
        return ROLE_CAPABILITIES.get(self.role, set())


class RefreshSession(Base):
    __tablename__ = "refresh_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
    user_agent: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ip: Mapped[Optional[str]] = mapped_column(String(45), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    replaced_by: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("refresh_sessions.id"), nullable=True)

    user: Mapped[User] = relationship("User", back_populates="refresh_sessions")
    replacement: Mapped[Optional["RefreshSession"]] = relationship(
        "RefreshSession", remote_side=[id], backref="replaced_session"
    )

    __table_args__ = (
        Index("ix_refresh_sessions_user_active", "user_id", "revoked_at", postgresql_where=None),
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
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)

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
    lots: Mapped[list["Lot"]] = relationship("Lot", back_populates="supplier")
    movements: Mapped[list["Movement"]] = relationship("Movement", back_populates="supplier")


class Product(Base):
    """Articolo/inventario base — fonte di verità in PostgreSQL."""
    __tablename__ = "products"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False, index=True)
    sku: Mapped[Optional[str]] = mapped_column(String(100), nullable=True, index=True)
    default_unit: Mapped[str] = mapped_column(String(20), nullable=False)
    default_supplier_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("suppliers.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    supplier: Mapped[Optional["Supplier"]] = relationship("Supplier", back_populates="products")
    lots: Mapped[list["Lot"]] = relationship("Lot", back_populates="product")
    movements: Mapped[list["Movement"]] = relationship("Movement", back_populates="product")


class Lot(Base):
    """Lotto di magazzino — fonte di verità in PostgreSQL.

    Riferisce un prodotto obbligatorio e un fornitore opzionale.
    I movimenti restano in IndexedDB (frontend) e non sono rappresentati qui.
    """
    __tablename__ = "lots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    product_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("products.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    supplier_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("suppliers.id", ondelete="SET NULL"), nullable=True, index=True
    )
    quantity: Mapped[float] = mapped_column(nullable=False, default=0.0)
    expiry_date: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    lot_number: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    product: Mapped["Product"] = relationship("Product", back_populates="lots")
    supplier: Mapped[Optional["Supplier"]] = relationship("Supplier", back_populates="lots")
    movements: Mapped[list["Movement"]] = relationship("Movement", back_populates="lot")


class Movement(Base):
    """Movimento di magazzino — fonte di verità in PostgreSQL.

    Riferisce un prodotto obbligatorio, un fornitore e un lotto opzionali.
    I tipi minimi sono IN (entrata) e OUT (uscita).
    Non introduce calcoli automatici di giacenza.
    """
    __tablename__ = "movements"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    product_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("products.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    supplier_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("suppliers.id", ondelete="SET NULL"), nullable=True, index=True
    )
    lot_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("lots.id", ondelete="SET NULL"), nullable=True, index=True
    )
    type: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    quantity: Mapped[float] = mapped_column(nullable=False)
    note: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    document_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("documents.id", ondelete="SET NULL"), nullable=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    product: Mapped["Product"] = relationship("Product", back_populates="movements")
    supplier: Mapped[Optional["Supplier"]] = relationship("Supplier", back_populates="movements")
    lot: Mapped[Optional["Lot"]] = relationship("Lot", back_populates="movements")
    document: Mapped[Optional["Document"]] = relationship(
        "Document",
        back_populates="movements",
    )


class Document(Base):
    """Documento — fonte di verità in PostgreSQL.

    Rappresenta un documento caricato nel sistema (fattura, DDT, bolla).
    """
    __tablename__ = "documents"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    file_name: Mapped[str] = mapped_column(String(255), nullable=False)  # nome originale del file caricato
    stored_filename: Mapped[str] = mapped_column(String(255), nullable=False)  # nome file salvato su disco
    storage_path: Mapped[str] = mapped_column(String(500), nullable=False)  # percorso relativo del file
    mime_type: Mapped[str] = mapped_column(String(100), nullable=False)  # tipo MIME del file
    file_size: Mapped[int] = mapped_column(Integer, nullable=False)  # dimensione in byte
    file_hash: Mapped[str] = mapped_column(String(64), nullable=False)  # hash SHA-256 del contenuto
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="draft")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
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

    movements: Mapped[list["Movement"]] = relationship("Movement", back_populates="document")

    @property
    def has_review(self) -> bool:
        return self.reviewed_header_json is not None

