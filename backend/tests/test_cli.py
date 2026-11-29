"""Test per il comando CLI create-user.

Usa il database di test fornito da conftest (testcontainers Postgres o DB E2E
tramite E2E_TEST_DB=1). I test sono idempotenti: non presuppongono un DB vuoto.
"""

from unittest.mock import patch

import pytest

from app.cli import (
    MIN_PASSWORD_LENGTH,
    ROLE_MAP,
    validate_passwords,
    create_user_in_db,
    run_create_user_interactive,
)
from app.models import RoleEnum, User


class TestValidatePasswords:
    def test_passwords_match_and_long_enough(self):
        """Password corrispondenti e sufficientemente lunghe non sollevano eccezione."""
        validate_passwords("SecurePass123!", "SecurePass123!")

    def test_passwords_do_not_match(self):
        """Password diverse sollevano ValueError."""
        with pytest.raises(ValueError, match="non coincidono"):
            validate_passwords("Pass1234!", "Pass1234!!")

    def test_password_too_short(self):
        """Password sotto la lunghezza minima sollevano ValueError."""
        with pytest.raises(ValueError, match="troppo corta"):
            validate_passwords("short", "short")

    def test_min_password_length_constant(self):
        """La lunghezza minima è almeno 8 caratteri."""
        assert MIN_PASSWORD_LENGTH >= 8


class TestCreateUserInDB:
    @pytest.mark.asyncio
    async def test_create_user_admin(self, db_session):
        """Creazione utente admin: utente salvato con ruolo admin e password hashata."""
        user = await create_user_in_db("admin@test.com", RoleEnum.ADMIN, "SecurePass123!")

        assert user is not None
        assert user.email == "admin@test.com"
        assert user.username == "admin@test.com"
        assert user.role == RoleEnum.ADMIN
        assert user.is_active is True

    @pytest.mark.asyncio
    async def test_password_not_stored_plaintext(self, db_session):
        """La password non viene mai salvata in chiaro nel database."""
        user = await create_user_in_db("hash@test.com", RoleEnum.OPERATORE, "SecurePass123!")

        assert user is not None
        assert user.password_hash != "SecurePass123!"
        assert user.password_hash.startswith("$2b$") or user.password_hash.startswith("$2a$")

    @pytest.mark.asyncio
    async def test_duplicate_email(self, db_session):
        """Email duplicata restituisce lo stesso utente esistente (idempotente)."""
        result1 = await create_user_in_db("dup@test.com", RoleEnum.ADMIN, "SecurePass123!")
        assert result1 is not None
        assert result1.email == "dup@test.com"

        result2 = await create_user_in_db("dup@test.com", RoleEnum.ADMIN, "SecurePass123!")
        assert result2 is not None
        assert result2.id == result1.id

    @pytest.mark.asyncio
    async def test_create_user_operator(self, db_session):
        """Creazione utente operatore."""
        user = await create_user_in_db("op@test.com", RoleEnum.OPERATORE, "SecurePass123!")

        assert user is not None
        assert user.role == RoleEnum.OPERATORE

    @pytest.mark.asyncio
    async def test_create_user_viewer(self, db_session):
        """Creazione utente viewer (lettura)."""
        user = await create_user_in_db("view@test.com", RoleEnum.LETTURA, "SecurePass123!")

        assert user is not None
        assert user.role == RoleEnum.LETTURA


class TestRunCreateUserInteractive:
    def test_password_mismatch_exits_1(self, monkeypatch):
        """Password non corrispondenti -> codice uscita 1, nessuna scrittura DB."""
        inputs = iter(["test@test.com", "admin"])
        passwords = iter(["Pass1234!", "Pass1234!!"])
        monkeypatch.setattr("builtins.input", lambda prompt="": next(inputs))
        monkeypatch.setattr("getpass.getpass", lambda prompt="": next(passwords))

        result = run_create_user_interactive()
        assert result == 1

    def test_password_too_short_exits_1(self, monkeypatch):
        """Password troppo corta -> codice uscita 1, nessuna scrittura DB."""
        inputs = iter(["test@test.com", "admin"])
        passwords = iter(["short", "short"])
        monkeypatch.setattr("builtins.input", lambda prompt="": next(inputs))
        monkeypatch.setattr("getpass.getpass", lambda prompt="": next(passwords))

        result = run_create_user_interactive()
        assert result == 1

    def test_invalid_role_exits_1(self, monkeypatch):
        """Ruolo non valido -> codice uscita 1."""
        inputs = iter(["test@test.com", "superuser"])
        monkeypatch.setattr("builtins.input", lambda prompt="": next(inputs))
        # getpass non viene chiamato se il ruolo non e' valido
        monkeypatch.setattr("getpass.getpass", lambda prompt="": "should_not_be_called")

        result = run_create_user_interactive()
        assert result == 1

    def test_role_map_contains_expected_roles(self):
        """ROLE_MAP contiene i tre ruoli attesi."""
        assert set(ROLE_MAP.keys()) == {"admin", "operator", "viewer"}
        assert ROLE_MAP["admin"] == RoleEnum.ADMIN
        assert ROLE_MAP["operator"] == RoleEnum.OPERATORE
        assert ROLE_MAP["viewer"] == RoleEnum.LETTURA
