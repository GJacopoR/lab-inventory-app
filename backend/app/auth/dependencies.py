"""FastAPI authentication dependencies."""
import logging
from typing import Optional

from fastapi import Cookie, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.security import decode_token
from app.config import settings
from app.database import get_db
from app.logging_config import log_user
from app.models import CapabilityEnum, RefreshSession, User

logger = logging.getLogger("app.auth")


async def get_current_user(
    request: Request,
    access_token: Optional[str] = Cookie(None, alias="access_token"),
    db: AsyncSession = Depends(get_db),
) -> User:
    """Get current authenticated user from access token cookie."""
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Non autenticato",
        headers={"WWW-Authenticate": "Bearer"},
    )

    # Try Authorization header first (for API clients), then cookie
    auth_header = request.headers.get("Authorization")
    token = None
    if auth_header and auth_header.startswith("Bearer "):
        token = auth_header[7:]
    elif access_token:
        token = access_token

    if not token:
        raise credentials_exception

    payload = decode_token(token)
    if not payload:
        raise credentials_exception

    user_id = int(payload.get("sub", 0))
    if not user_id:
        raise credentials_exception

    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()

    if not user or not user.is_active:
        raise credentials_exception

    log_user(user.id)
    return user


async def get_current_user_optional(
    request: Request,
    access_token: Optional[str] = Cookie(None, alias="access_token"),
    db: AsyncSession = Depends(get_db),
) -> Optional[User]:
    """Get current user if authenticated, otherwise None."""
    try:
        return await get_current_user(request, access_token, db)
    except HTTPException:
        return None


def require_capability(capability: CapabilityEnum):
    """Dependency factory for capability-based authorization."""

    async def capability_checker(current_user: User = Depends(get_current_user)) -> User:
        if capability not in current_user.get_capabilities():
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Permesso richiesto: {capability.value}",
            )
        return current_user

    return capability_checker


async def validate_refresh_token(
    refresh_token: Optional[str] = Cookie(None, alias="refresh_token"),
    db: AsyncSession = Depends(get_db),
) -> RefreshSession:
    """Validate refresh token from cookie and return session."""
    if not refresh_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token mancante",
        )

    token_hash = hashlib.sha256(refresh_token.encode()).hexdigest()

    from sqlalchemy import select
    from app.auth.security import hash_refresh_token

    # FOR UPDATE: due refresh contemporanei con lo stesso token (più schede) si serializzano;
    # il secondo vede la rotazione del primo e passa dalla tolleranza qui sotto.
    result = await db.execute(
        select(RefreshSession).where(RefreshSession.token_hash == token_hash).with_for_update()
    )
    session = result.scalar_one_or_none()

    if not session:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sessione non valida",
        )
    log_user(session.user_id)

    # Tolleranza (PR-11, audit D28): un token ruotato da meno di refresh_reuse_grace_seconds
    # (refresh concorrente da un'altra scheda) è accettato senza revocare tutte le sessioni.
    # La finestra parte dalla prima rotazione e non si allunga con i riusi successivi.
    if (
        session.revoked_at is not None
        and session.replaced_by is not None
        and settings.refresh_reuse_grace_seconds > 0
        and datetime.now(timezone.utc) - session.revoked_at < timedelta(seconds=settings.refresh_reuse_grace_seconds)
        and session.expires_at > datetime.now(timezone.utc)
    ):
        return session

    # Reuse detection: if this token was already revoked, revoke ALL user sessions
    if session.revoked_at is not None:
        # Revoke all sessions for this user
        await db.execute(
            RefreshSession.__table__.update()
            .where(RefreshSession.user_id == session.user_id)
            .where(RefreshSession.revoked_at.is_(None))
            .values(revoked_at=datetime.now(timezone.utc))
        )
        await db.commit()
        logger.warning("Rinnovo con una sessione già usata: revocate tutte, utente=%s", session.user_id)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token riutilizzato: tutte le sessioni sono state revocate",
        )

    if not session.is_valid():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sessione scaduta",
        )

    return session


# Import at bottom to avoid circular import
import hashlib
from datetime import datetime, timedelta, timezone