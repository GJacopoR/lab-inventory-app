"""Test configuration and fixtures.

Database di test (PR-8, audit A04): sempre e solo `inventory_test`.
- In locale `npm run e2e:backend:test` lo ricrea vuoto sul PostgreSQL E2E (porta 55433) e
  passa DATABASE_URL; senza DATABASE_URL si usa un container testcontainers (CI, o
  `cd backend && pytest` con Docker acceso) con lo stesso nome di database.
- Lo schema si crea una volta per sessione con `alembic upgrade head` (come in produzione,
  niente create_all). Prima di ogni test tutte le tabelle applicative vengono svuotate
  (TRUNCATE ... RESTART IDENTITY): ogni test parte da un DB vuoto e due esecuzioni
  consecutive danno lo stesso esito. Si usa il TRUNCATE e non il rollback per test perché i
  test di concorrenza (PR-4) hanno bisogno di commit reali tra connessioni diverse.
- Il database E2E `inventory_e2e` (backend 8010, Playwright) non è mai ammesso.
- I file caricati vanno in una cartella temporanea della sessione (`UPLOAD_DIR`, PR-10a), mai
  in `backend/app/api/uploads` condivisa con demo ed E2E.
"""
import os
import subprocess
import sys
from pathlib import Path
from typing import AsyncGenerator, Optional

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from testcontainers.postgres import PostgresContainer

from sqlalchemy import text
from sqlalchemy.engine import make_url

from app.config import settings
from app.database import get_db
from app.main import app
from app.models import Base, User, RoleEnum
from app.auth.security import hash_password


# Set test environment
os.environ["ENVIRONMENT"] = "test"
os.environ["COOKIE_SECURE"] = "false"
os.environ["JWT_SECRET"] = "test-secret-key-for-testing-only-32chars"


TEST_DB_NAME = "inventory_test"
BACKEND_DIR = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="session")
def postgres_container() -> Optional[PostgresContainer]:
    """Start a PostgreSQL container (database inventory_test) unless DATABASE_URL is set."""
    if os.environ.get("DATABASE_URL"):
        yield None
        return
    container = PostgresContainer("postgres:16-alpine", dbname=TEST_DB_NAME)
    container.start()
    yield container
    container.stop()


def assert_test_database(url: str) -> str:
    """Guardia: i test girano solo su un database chiamato inventory_test (mai E2E, demo, prod)."""
    name = make_url(url).database
    if name != TEST_DB_NAME:
        raise RuntimeError(
            f"I test backend girano solo sul database {TEST_DB_NAME!r}, non su {name!r}. "
            "Usa npm run e2e:backend:test (lo ricrea sul PostgreSQL E2E) oppure togli DATABASE_URL "
            "per usare testcontainers."
        )
    return url


@pytest.fixture(scope="session")
def database_url(postgres_container: Optional[PostgresContainer]) -> str:
    """URL del database di test: DATABASE_URL (runner locale, CI) o testcontainers."""
    if os.environ.get("DATABASE_URL"):
        url = os.environ["DATABASE_URL"]
    else:
        url = postgres_container.get_connection_url().replace("psycopg2", "asyncpg")
    return assert_test_database(url)


@pytest.fixture(scope="session")
def migrated_database(database_url: str) -> str:
    """Crea lo schema con `alembic upgrade head`, una volta per sessione (in un sottoprocesso)."""
    env = {**os.environ, "DATABASE_URL": database_url, "ENVIRONMENT": "test",
           "JWT_SECRET": "test-secret-key-for-testing-only-32chars"}
    result = subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=BACKEND_DIR, env=env, capture_output=True, text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(f"alembic upgrade head fallito sul DB di test:\n{result.stderr[-2000:]}")
    return database_url


@pytest.fixture(scope="session")
def upload_root(tmp_path_factory) -> str:
    """Cartella degli upload dei test (PR-10a, audit D17): temporanea, mai backend/app/api/uploads."""
    return str(tmp_path_factory.mktemp("uploads"))


@pytest_asyncio.fixture(scope="function", autouse=True)
async def setup_database(migrated_database: str, upload_root: str):
    """Collega l'app al DB di test e svuota tutte le tabelle applicative prima del test."""
    database_url = assert_test_database(migrated_database)

    # Override settings for test
    settings.upload_dir = upload_root
    settings.database_url = database_url
    settings.cookie_secure = False
    settings.jwt_secret = "test-secret-key-for-testing-only-32chars"
    # I login falliti si contano in memoria per processo (PR-11): ogni test parte da zero.
    from app.auth.rate_limit import login_rate_limiter
    login_rate_limiter.clear()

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

    # Ogni test parte da tabelle vuote (alembic_version resta: lo schema è già alla head).
    from app.models import Base
    tables = ", ".join(f'"{t.name}"' for t in Base.metadata.sorted_tables)
    async with test_engine.begin() as conn:
        await conn.execute(text(f"TRUNCATE TABLE {tables} RESTART IDENTITY CASCADE"))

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