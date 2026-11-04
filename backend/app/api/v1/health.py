"""Health and readiness endpoints."""
import httpx
from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db

router = APIRouter(prefix="", tags=["health"])


@router.get("/health")
async def health() -> dict:
    """Liveness probe - returns 200 if application is running."""
    return {"status": "ok"}


@router.get("/ready")
async def readiness(db: AsyncSession = Depends(get_db)) -> dict:
    """Readiness probe - verifies database and OCR service connectivity."""
    checks = {}

    # Database check
    try:
        await db.execute(text("SELECT 1"))
        checks["db"] = True
    except Exception:
        checks["db"] = False

    # OCR service check (non-blocking in M1A - returns false if not available)
    try:
        async with httpx.AsyncClient(timeout=settings.ocr_timeout_seconds) as client:
            resp = await client.get(f"{settings.ocr_service_url}/health")
            checks["ocr"] = resp.status_code == 200
    except Exception:
        checks["ocr"] = False

    return checks