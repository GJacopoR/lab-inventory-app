"""Document CRUD API endpoints."""
import hashlib
import os
import uuid
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, status, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_capability
from app.config import settings
from app.database import get_db
from app.models import CapabilityEnum, Document
from app.schemas.document import (
    DocumentCreate,
    DocumentListItem,
    DocumentResponse,
    DocumentUpdate,
)

VALID_DOCUMENT_STATUSES = {"draft", "saved"}
VALID_MIME_TYPES = {"application/pdf", "image/png", "image/jpeg"}
MAX_FILE_SIZE = 50 * 1024 * 1024  # 50 MB

router = APIRouter(prefix="/documents", tags=["documents"])


def _validate_document_status(status_value: Optional[str]) -> None:
    if status_value is not None and status_value.lower() not in VALID_DOCUMENT_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Stato documento non valido: usa 'draft' o 'saved'",
        )


@router.get("", response_model=List[DocumentListItem])
async def list_documents(
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    search: Optional[str] = Query(None, description="Cerca per nome file"),
) -> List[DocumentListItem]:
    """List documents with optional search, pagination."""
    stmt = select(Document)
    if search:
        stmt = stmt.where(Document.file_name.ilike(f"%{search}%"))
    stmt = stmt.offset(skip).limit(limit)
    result = await db.execute(stmt)
    documents = result.scalars().all()
    return [DocumentListItem.model_validate(doc) for doc in documents]


@router.get("/{document_id}", response_model=DocumentResponse)
async def get_document(
    document_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
) -> DocumentResponse:
    """Get a single document by ID."""
    result = await db.execute(select(Document).where(Document.id == document_id))
    document = result.scalar_one_or_none()
    if not document:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")
    return DocumentResponse.model_validate(document)


@router.post("", response_model=DocumentResponse, status_code=status.HTTP_201_CREATED)
async def create_document(
    document_in: DocumentCreate,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> DocumentResponse:
    """Create a new document record (metadata only, no file)."""
    document = Document(
        file_name=document_in.file_name,
        stored_filename=document_in.stored_filename,
        storage_path=document_in.storage_path,
        mime_type=document_in.mime_type,
        file_size=document_in.file_size,
        file_hash=document_in.file_hash,
        status=document_in.status,
    )
    db.add(document)
    await db.commit()
    await db.refresh(document)
    return DocumentResponse.model_validate(document)


@router.post("/upload", response_model=DocumentResponse, status_code=status.HTTP_201_CREATED)
async def upload_document(
    file: UploadFile = File(...),
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> DocumentResponse:
    """Upload a document file and store it on the local filesystem."""
    # Validate file type
    content_type = file.content_type or "application/octet-stream"
    if content_type not in VALID_MIME_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Tipo di file non supportato: {content_type}. Formati accettati: PDF, PNG, JPEG.",
        )

    # Read file content
    contents = await file.read()
    file_size = len(contents)

    # Validate file size
    if file_size > MAX_FILE_SIZE:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"File troppo grande: {file_size} byte. Limite: {MAX_FILE_SIZE} byte.",
        )

    # Compute SHA-256 hash
    file_hash = hashlib.sha256(contents).hexdigest()

    # Generate safe stored filename: UUID + original extension
    original_filename = file.filename or "document.pdf"
    _, ext = os.path.splitext(original_filename)
    stored_filename = f"{uuid.uuid4().hex}{ext.lower()}"

    # Build storage path relative to backend app dir
    upload_dir = os.path.join(os.path.dirname(os.path.dirname(__file__)), "uploads")
    os.makedirs(upload_dir, exist_ok=True)
    storage_path = os.path.join("uploads", stored_filename)
    full_path = os.path.join(upload_dir, stored_filename)

    # Write file to disk
    with open(full_path, "wb") as f:
        f.write(contents)

    # Create document record
    document = Document(
        file_name=original_filename,
        stored_filename=stored_filename,
        storage_path=storage_path,
        mime_type=content_type,
        file_size=file_size,
        file_hash=file_hash,
        status="saved",
    )
    db.add(document)
    await db.commit()
    await db.refresh(document)
    return DocumentResponse.model_validate(document)


@router.get("/{document_id}/file")
async def get_document_file(
    document_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
):
    """Download/view a document file by ID."""
    result = await db.execute(select(Document).where(Document.id == document_id))
    document = result.scalar_one_or_none()
    if not document:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")

    # Build full path
    upload_dir = os.path.join(os.path.dirname(os.path.dirname(__file__)), "uploads")
    full_path = os.path.join(upload_dir, document.storage_path.split(os.sep)[-1])

    if not os.path.exists(full_path):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File non trovato")

    return FileResponse(
        path=full_path,
        media_type=document.mime_type,
        filename=document.file_name,
    )


@router.patch("/{document_id}", response_model=DocumentResponse)
async def update_document(
    document_id: int,
    document_in: DocumentUpdate,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_EDIT)),
    db: AsyncSession = Depends(get_db),
) -> DocumentResponse:
    """Update an existing document."""
    result = await db.execute(select(Document).where(Document.id == document_id))
    document = result.scalar_one_or_none()
    if not document:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")

    _validate_document_status(document_in.status)

    update_data = document_in.model_dump(exclude_unset=True)
    if "status" in update_data and update_data["status"] is not None:
        update_data["status"] = update_data["status"].lower()
    for field, value in update_data.items():
        setattr(document, field, value)
    await db.commit()
    await db.refresh(document)
    return DocumentResponse.model_validate(document)


@router.delete("/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(
    document_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_DELETE)),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete a document and its file."""
    result = await db.execute(select(Document).where(Document.id == document_id))
    document = result.scalar_one_or_none()
    if not document:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")

    # Delete file from disk
    upload_dir = os.path.join(os.path.dirname(os.path.dirname(__file__)), "uploads")
    full_path = os.path.join(upload_dir, document.storage_path.split(os.sep)[-1])
    if os.path.exists(full_path):
        os.remove(full_path)

    await db.delete(document)
    await db.commit()
