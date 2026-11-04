"""Pydantic schemas for authentication API."""
from pydantic import BaseModel, EmailStr, Field
from typing import Optional, List

from app.models import RoleEnum, CapabilityEnum


class LoginRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=100)
    password: str = Field(..., min_length=1)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int  # seconds


class MeResponse(BaseModel):
    id: int
    username: str
    email: Optional[str]
    role: RoleEnum
    capabilities: List[CapabilityEnum]
    is_active: bool


class RefreshRequest(BaseModel):
    """Empty body - refresh token comes from cookie."""
    pass


class LogoutAllRequest(BaseModel):
    """Empty body - no additional data needed."""
    pass


class ErrorResponse(BaseModel):
    detail: str