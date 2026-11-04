"""Authentication API endpoints."""
import hashlib
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Cookie, Depends, HTTPException, Response, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user, validate_refresh_token
from app.auth.security import (
    create_access_token,
    create_refresh_token,
    hash_password,
    hash_refresh_token,
    verify_password,
)
from app.config import settings
from app.database import get_db
from app.models import RefreshSession, User
from app.schemas.auth import LoginRequest, MeResponse, TokenResponse

router = APIRouter(prefix="/auth", tags=["auth"])


def set_refresh_cookie(response: Response, token: str) -> None:
    """Set httpOnly Secure refresh token cookie."""
    response.set_cookie(
        key="refresh_token",
        value=token,
        httponly=True,
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite,
        domain=settings.cookie_domain,
        max_age=settings.refresh_token_expire_days * 24 * 60 * 60,
        path="/",
    )


def clear_refresh_cookie(response: Response) -> None:
    """Clear refresh token cookie."""
    response.delete_cookie(
        key="refresh_token",
        httponly=True,
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite,
        path="/",
    )


def set_access_cookie(response: Response, token: str) -> None:
    """Set access token cookie (optional, for browser convenience)."""
    response.set_cookie(
        key="access_token",
        value=token,
        httponly=True,
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite,
        domain=settings.cookie_domain,
        max_age=settings.access_token_expire_minutes * 60,
        path="/",
    )


def clear_access_cookie(response: Response) -> None:
    """Clear access token cookie."""
    response.delete_cookie(
        key="access_token",
        httponly=True,
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite,
        path="/",
    )


@router.post("/login", response_model=TokenResponse)
async def login(
    response: Response,
    credentials: LoginRequest,
    db: AsyncSession = Depends(get_db),
) -> TokenResponse:
    """Authenticate user and issue access + refresh tokens."""
    result = await db.execute(select(User).where(User.username == credentials.username))
    user = result.scalar_one_or_none()

    if not user or not verify_password(credentials.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Credenziali non valide",
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Utente disattivato",
        )

    capabilities = [c.value for c in user.get_capabilities()]
    access_token = create_access_token(user.id, capabilities)

    refresh_token = create_refresh_token()
    token_hash = hash_refresh_token(refresh_token)

    expires_at = datetime.now(timezone.utc) + timedelta(days=settings.refresh_token_expire_days)
    session = RefreshSession(
        user_id=user.id,
        token_hash=token_hash,
        expires_at=expires_at,
    )
    db.add(session)
    await db.commit()

    set_refresh_cookie(response, refresh_token)
    set_access_cookie(response, access_token)

    return TokenResponse(
        access_token=access_token,
        expires_in=settings.access_token_expire_minutes * 60,
    )


@router.get("/me", response_model=MeResponse)
async def me(current_user: User = Depends(get_current_user)) -> MeResponse:
    """Get current user info and capabilities."""
    return MeResponse(
        id=current_user.id,
        username=current_user.username,
        email=current_user.email,
        role=current_user.role,
        capabilities=list(current_user.get_capabilities()),
        is_active=current_user.is_active,
    )


@router.post("/refresh", response_model=TokenResponse)
async def refresh(
    response: Response,
    session: RefreshSession = Depends(validate_refresh_token),
    db: AsyncSession = Depends(get_db),
) -> TokenResponse:
    """Rotate refresh token and issue new access token."""
    # Get user
    result = await db.execute(select(User).where(User.id == session.user_id))
    user = result.scalar_one_or_none()

    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Utente non valido",
        )

    # Revoke current session
    session.revoked_at = datetime.now(timezone.utc)

    # Create new refresh token
    new_refresh_token = create_refresh_token()
    new_token_hash = hash_refresh_token(new_refresh_token)

    expires_at = datetime.now(timezone.utc) + timedelta(days=settings.refresh_token_expire_days)
    new_session = RefreshSession(
        user_id=user.id,
        token_hash=new_token_hash,
        expires_at=expires_at,
    )
    db.add(new_session)
    await db.flush()  # Get new_session.id assigned

    # Link rotation
    session.replaced_by = new_session.id

    # Create new access token
    capabilities = [c.value for c in user.get_capabilities()]
    access_token = create_access_token(user.id, capabilities)

    await db.commit()

    set_refresh_cookie(response, new_refresh_token)
    set_access_cookie(response, access_token)

    return TokenResponse(
        access_token=access_token,
        expires_in=settings.access_token_expire_minutes * 60,
    )


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    response: Response,
    session: Optional[RefreshSession] = Depends(validate_refresh_token),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Revoke current refresh session (single device logout)."""
    if session:
        session.revoked_at = datetime.now(timezone.utc)
        await db.commit()

    clear_refresh_cookie(response)
    clear_access_cookie(response)

    # Return the response with cookies set, not a new Response
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


@router.post("/logout-all", status_code=status.HTTP_204_NO_CONTENT)
async def logout_all(
    response: Response,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Revoke all refresh sessions for current user (all devices)."""
    await db.execute(
        update(RefreshSession)
        .where(RefreshSession.user_id == current_user.id)
        .where(RefreshSession.revoked_at.is_(None))
        .values(revoked_at=datetime.now(timezone.utc))
    )
    await db.commit()

    clear_refresh_cookie(response)
    clear_access_cookie(response)

    response.status_code = status.HTTP_204_NO_CONTENT
    return response