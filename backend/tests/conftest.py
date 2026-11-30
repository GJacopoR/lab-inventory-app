"""Test configuration and fixtures."""
import os
from typing import AsyncGenerator, Optional

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from testcontainers.postgres import PostgresContainer

from app.config import settings
from app.database import get_db
from app.main import app
from app.models import Base, User, RoleEnum
from app.auth.security import hash_password


# Set test environment
os.environ["ENVIRONMENT"] = "test"
os.environ["COOKIE_SECURE"] = "false"
os.environ["JWT_SECRET"] = "test-secret-key-for-testing-only-32chars"


@pytest.fixture(scope="session")
def postgres_container() -> Optional[PostgresContainer]:
    """Start PostgreSQL container for tests, unless DATABASE_URL is already set (E2E DB)."""
    if os.environ.get("DATABASE_URL"):
        yield None
        return
    container = PostgresContainer("postgres:16-alpine")
    container.start()
    yield container
    container.stop()


@pytest.fixture(scope="session")
def database_url(postgres_container: Optional[PostgresContainer]) -> str:
    """Get database URL from env (E2E DB) or from testcontainers."""
    if os.environ.get("DATABASE_URL"):
        return os.environ["DATABASE_URL"]
    url = postgres_container.get_connection_url()
    return url.replace("psycopg2", "asyncpg")


@pytest_asyncio.fixture(scope="function", autouse=True)
async def setup_database(database_url: str):
    """Create tables in test database, or reuse existing E2E DB (no reset)."""
    # Protezione: impedisci l'uso su database non-E2E (demo/produzione)
    if not os.environ.get("E2E_TEST_DB"):
        if "inventory_e2e" not in database_url:
            raise RuntimeError(
                f"Database URL non è un database E2E: {database_url}. "
                "Imposta E2E_TEST_DB=1 e DATABASE_URL sul database inventory_e2e."
            )

    # Override settings for test
    settings.database_url = database_url
    settings.cookie_secure = False
    settings.jwt_secret = "test-secret-key-for-testing-only-32chars"

    # Recreate engine with test URL
    from app.database import engine as _engine, AsyncSessionLocal as _AsyncSessionLocal
    await _engine.dispose()

    from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker
    test_engine = create_async_engine(database_url, pool_pre_ping=True)
    test_session_local = async_sessionmaker(test_engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)

    # Patch the module-level engine and session factory
    import app.database as db_module
    db_module.engine = test_engine
    db_module.AsyncSessionLocal = test_session_local

    if not os.environ.get("E2E_TEST_DB"):
        # Su DB di test (testcontainers): ricrea lo schema da zero.
        from app.models import Base
        async with test_engine.begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)
            await conn.run_sync(Base.metadata.create_all)

    yield

    await test_engine.dispose()


@pytest_asyncio.fixture
async def db_session(setup_database) -> AsyncGenerator:
    """Provide database session for tests."""
    from app.database import AsyncSessionLocal
    async with AsyncSessionLocal() as session:
        yield session
        await session.rollback()


@pytest_asyncio.fixture
async def client(db_session) -> AsyncGenerator[AsyncClient, None]:
    """Test client with dependency override."""
    async def override_get_db():
        yield db_session
    app.dependency_overrides[get_db] = override_get_db
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac
    app.dependency_overrides.clear()


@pytest_asyncio.fixture
async def test_user(db_session) -> User:
    """Create or reuse a test user (idempotent on shared/E2E DB)."""
    from sqlalchemy import select
    from app.models import User, RoleEnum

    result = await db_session.execute(select(User).where(User.username == "testuser"))
    user = result.scalar_one_or_none()
    if user is None:
        user = User(
            username="testuser",
            email="test@example.com",
            password_hash=hash_password("testpass123"),
            role=RoleEnum.OPERATORE,
            is_active=True,
        )
        db_session.add(user)
    else:
        user.password_hash = hash_password("testpass123")
        user.role = RoleEnum.OPERATORE
        user.is_active = True
    await db_session.commit()
    await db_session.refresh(user)
    return user


@pytest_asyncio.fixture
async def admin_user(db_session) -> User:
    """Create or reuse an admin test user (idempotent on shared/E2E DB)."""
    from sqlalchemy import select
    from app.models import User, RoleEnum

    result = await db_session.execute(select(User).where(User.username == "admin"))
    user = result.scalar_one_or_none()
    if user is None:
        user = User(
            username="admin",
            email="admin@example.com",
            password_hash=hash_password("adminpass123"),
            role=RoleEnum.ADMIN,
            is_active=True,
        )
        db_session.add(user)
    else:
        user.password_hash = hash_password("adminpass123")
        user.role = RoleEnum.ADMIN
        user.is_active = True
    await db_session.commit()
    await db_session.refresh(user)
    return user