"""Database connection and session management."""
from contextlib import asynccontextmanager
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker
from sqlalchemy.pool import NullPool

from app.config import settings


engine = create_async_engine(
    settings.database_url,
    echo=settings.environment == "development",
    poolclass=NullPool if settings.environment == "test" else None,
    pool_pre_ping=True,
    hide_parameters=True,  # D26: i valori delle query (nomi, hash) non finiscono nei log
)

AsyncSessionLocal = async_sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
)


async def get_db() -> AsyncSession:
    """FastAPI dependency for database session.

    Su qualunque eccezione dell'endpoint (incluso IntegrityError al commit) la transazione
    viene annullata esplicitamente prima di chiudere la sessione.
    """
    async with AsyncSessionLocal() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()


@asynccontextmanager
async def get_db_context() -> AsyncSession:
    """Context manager for database session (for background tasks)."""
    async with AsyncSessionLocal() as session:
        try:
            yield session
        finally:
            await session.close()


async def close_db() -> None:
    """Close database connections."""
    await engine.dispose()