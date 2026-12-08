"""Authentication security utilities: JWT, password hashing, token hashing."""
import hashlib
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

import bcrypt
from jose import jwt

from app.config import settings

# bcrypt considera solo i primi 72 byte della password. passlib (usato fino a PR-11) li
# troncava in silenzio: si tronca allo stesso modo, così gli hash esistenti restano validi.
BCRYPT_MAX_BYTES = 72
_BCRYPT_HASH = re.compile(r"\$2[abxy]\$\d{2}\$[./A-Za-z0-9]{53}")


def _password_bytes(password: str) -> bytes:
    return password.encode("utf-8")[:BCRYPT_MAX_BYTES]


def hash_password(password: str) -> str:
    """Hash bcrypt della password (formato $2b$, costo settings.bcrypt_rounds)."""
    return bcrypt.hashpw(_password_bytes(password), bcrypt.gensalt(rounds=settings.bcrypt_rounds)).decode("ascii")


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verifica la password contro un hash bcrypt ($2a$, $2b$, $2y$); False se l'hash non è valido."""
    # Formato controllato prima: con un hash malformato bcrypt (Rust) va in panico con
    # un'eccezione che non deriva da Exception, e il login risponderebbe 500.
    if not isinstance(hashed_password, str) or not _BCRYPT_HASH.fullmatch(hashed_password):
        return False
    try:
        return bcrypt.checkpw(_password_bytes(plain_password), hashed_password.encode("ascii"))
    except (ValueError, TypeError, UnicodeEncodeError):
        return False


def create_access_token(subject: int, capabilities: list[str], expires_delta: Optional[timedelta] = None) -> str:
    """Create a JWT access token."""
    expire = datetime.now(timezone.utc) + (expires_delta or timedelta(minutes=settings.access_token_expire_minutes))
    to_encode = {
        "sub": str(subject),
        "cap": capabilities,
        "type": "access",
        "exp": expire,
        "iat": datetime.now(timezone.utc),
    }
    return jwt.encode(to_encode, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def create_refresh_token() -> str:
    """Generate a cryptographically secure refresh token."""
    return secrets.token_urlsafe(48)


def hash_refresh_token(token: str) -> str:
    """Hash a refresh token for storage (SHA-256)."""
    return hashlib.sha256(token.encode()).hexdigest()


def decode_token(token: str) -> Optional[dict]:
    """Decode and validate a JWT token."""
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
        if payload.get("type") != "access":
            return None
        return payload
    except Exception:
        return None


def get_token_expiry(token: str) -> Optional[datetime]:
    """Extract expiry from token without full validation (for logging)."""
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm], options={"verify_exp": False})
        exp = payload.get("exp")
        if exp:
            return datetime.fromtimestamp(exp, tz=timezone.utc)
    except Exception:
        pass
    return None