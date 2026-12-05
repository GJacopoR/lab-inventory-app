"""D11/D12: niente create_all all'avvio, avviso sulla revisione, JWT_SECRET (PR-4)."""
import asyncio

import pytest
from .integrity_helpers import (
    REVIEW_BODY, _assert_insufficient, _document, _login, _lot, _move, _product, _stock, _uid,
)


class TestStartupChecks:
    def _settings(self, environment: str, secret: str):
        from app.config import Settings

        return Settings.model_construct(environment=environment, jwt_secret=secret)

    @pytest.mark.parametrize("environment", ["development", "production"])
    @pytest.mark.parametrize("secret", ["", "corto-segreto-finto-31-caratteri"[:31]])
    def test_weak_secret_blocks_startup_outside_tests(self, environment, secret):
        from app.startup_checks import InsecureJwtSecretError, check_jwt_secret

        with pytest.raises(InsecureJwtSecretError) as exc:
            check_jwt_secret(self._settings(environment, secret))
        if secret:
            assert secret not in str(exc.value)  # il valore non compare mai nel messaggio
        assert "32" in str(exc.value)

    def test_strong_secret_and_test_environment_pass(self):
        from app.startup_checks import check_jwt_secret

        check_jwt_secret(self._settings("production", "x" * 32))
        check_jwt_secret(self._settings("test", ""))

    def test_lifespan_refuses_to_start_with_weak_secret(self, monkeypatch):
        from app import main
        from app.startup_checks import InsecureJwtSecretError

        monkeypatch.setattr(main, "settings", self._settings("development", "troppo-corto"))

        async def run():
            async with main.lifespan(main.app):
                pass

        with pytest.raises(InsecureJwtSecretError):
            asyncio.run(run())

    def test_migrations_have_a_single_head(self):
        from app.startup_checks import alembic_head_revisions

        assert len(alembic_head_revisions()) == 1


@pytest.mark.asyncio
class TestSchemaRevisionWarning:
    async def test_no_warning_when_db_at_head(self, setup_database):
        import os

        from app import database as db_module
        from app.startup_checks import warn_if_schema_outdated

        message = await warn_if_schema_outdated(db_module.engine)
        if os.environ.get("E2E_TEST_DB"):
            assert message is None  # DB E2E migrato con Alembic
        else:
            assert message and "alembic" in message.lower()  # schema da create_all

    async def test_warning_never_raises_when_db_unreachable(self):
        from sqlalchemy.ext.asyncio import create_async_engine

        from app.startup_checks import warn_if_schema_outdated

        bad = create_async_engine("postgresql+asyncpg://nobody:nopass@127.0.0.1:1/none")
        message = await warn_if_schema_outdated(bad)
        await bad.dispose()
        assert message and "Impossibile verificare" in message

    async def test_create_all_no_longer_runs_at_startup(self):
        from app import database

        assert not hasattr(database, "init_db")
