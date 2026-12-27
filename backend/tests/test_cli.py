"""Test per i comandi CLI sugli utenti: create-user e gestione (D54).

Usa il database di test fornito da conftest (inventory_test: runner locale o
testcontainers). Ogni test parte da tabelle vuote.
"""

import asyncio
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
import pytest_asyncio
from sqlalchemy import select

from app.cli import (
    MIN_PASSWORD_LENGTH,
    ROLE_MAP,
    UserCommandError,
    main,
    parse_role,
    validate_passwords,
    create_user_in_db,
    list_users_in_db,
    run_create_user_interactive,
    set_active_in_db,
    set_password_in_db,
    set_role_in_db,
)
from app.models import RefreshSession, RoleEnum, User


@pytest_asyncio.fixture(autouse=True)
async def empty_pool(setup_database):
    """Pool vuoto come all'avvio del comando: ogni run_* usa un proprio event loop e non può
    riusare la connessione aperta da setup_database."""
    import app.database as database

    await database.engine.dispose()


@pytest.fixture(autouse=True)
def terminal(monkeypatch):
    """Le password si chiedono solo in un terminale: come input e getpass, anche questo è finto."""
    monkeypatch.setattr(sys, "stdin", SimpleNamespace(isatty=lambda: True))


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


class TestUserCommands:
    """Password, ruolo e stato di un utente già in uso, con le sessioni aperte sui dispositivi (D54)."""

    @staticmethod
    async def login(client, password="SecurePass123!", username="mario@test.com"):
        """Login da un dispositivo: (codice, refresh token, access token)."""
        client.cookies.clear()
        response = await client.post(
            "/api/v1/auth/login", json={"username": username, "password": password}
        )
        refresh = client.cookies.get("refresh_token")
        client.cookies.clear()
        return response.status_code, refresh, response.json().get("access_token")

    @staticmethod
    async def refresh(client, token):
        client.cookies.clear()
        response = await client.post("/api/v1/auth/refresh", cookies={"refresh_token": token})
        new_token = client.cookies.get("refresh_token")
        client.cookies.clear()
        return response.status_code, new_token

    @staticmethod
    async def me(client, access_token):
        client.cookies.clear()
        return await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {access_token}"})

    async def test_password_change_closes_old_sessions(self, client):
        """Dopo il cambio: vecchia password e vecchie sessioni rifiutate, la nuova password entra."""
        await create_user_in_db("mario@test.com", RoleEnum.OPERATORE, "SecurePass123!")
        await create_user_in_db("altro@test.com", RoleEnum.OPERATORE, "SecurePass123!")
        _, phone, _ = await self.login(client)
        _, tablet, _ = await self.login(client)
        _, other, _ = await self.login(client, username="altro@test.com")

        await set_password_in_db("mario@test.com", "NuovaPass456!")

        assert (await self.login(client))[0] == 401
        status, phone_new, _ = await self.login(client, "NuovaPass456!")
        assert status == 200
        assert (await self.refresh(client, phone))[0] == 401
        assert (await self.refresh(client, tablet))[0] == 401
        # Il dispositivo rimasto con il cookie vecchio non chiude la sessione appena aperta.
        assert (await self.refresh(client, phone_new))[0] == 200
        # Le sessioni degli altri utenti restano.
        assert (await self.refresh(client, other))[0] == 200

    async def test_password_change_refuses_token_just_rotated(self, client):
        """La tolleranza per i refresh concorrenti non riapre una sessione chiusa dal cambio password."""
        await create_user_in_db("mario@test.com", RoleEnum.OPERATORE, "SecurePass123!")
        _, first, _ = await self.login(client)
        status, second = await self.refresh(client, first)
        assert status == 200

        await set_password_in_db("mario@test.com", "NuovaPass456!")

        assert (await self.refresh(client, first))[0] == 401
        assert (await self.refresh(client, second))[0] == 401

    async def test_password_change_waits_for_refresh_in_progress(self, db_session):
        """Un refresh in corso durante il cambio password non lascia una sessione aperta."""
        from datetime import datetime, timedelta, timezone

        user = await create_user_in_db("mario@test.com", RoleEnum.OPERATORE, "SecurePass123!")
        expires = datetime.now(timezone.utc) + timedelta(days=7)
        db_session.add(RefreshSession(user_id=user.id, token_hash="a" * 64, expires_at=expires))
        await db_session.commit()
        # Come validate_refresh_token e refresh: riga bloccata, poi nuova sessione e commit.
        await db_session.execute(select(RefreshSession).with_for_update())
        change = asyncio.create_task(set_password_in_db("mario@test.com", "NuovaPass456!"))
        await asyncio.sleep(0.8)
        assert not change.done()
        db_session.add(RefreshSession(user_id=user.id, token_hash="b" * 64, expires_at=expires))
        await db_session.commit()
        await asyncio.wait_for(change, 10)

        assert (await db_session.execute(select(RefreshSession.id))).scalars().all() == []

    async def test_disabled_user_is_out_immediately(self, client, admin_user):
        """Disattivato: richieste, refresh e login rifiutati; riattivato, rientra solo con un login."""
        await create_user_in_db("mario@test.com", RoleEnum.OPERATORE, "SecurePass123!")
        _, phone, access = await self.login(client)
        assert (await self.me(client, access)).status_code == 200

        user, changed = await set_active_in_db("mario@test.com", False)
        assert changed is True and user.is_active is False
        assert (await self.me(client, access)).status_code == 401
        assert (await self.refresh(client, phone))[0] == 401
        assert (await self.login(client))[0] == 403

        await set_active_in_db("mario@test.com", True)
        assert (await self.refresh(client, phone))[0] == 401
        assert (await self.login(client))[0] == 200

    async def test_role_change_applies_to_open_sessions(self, client, admin_user):
        """Il ruolo nuovo vale per la richiesta successiva, senza un nuovo login."""
        await create_user_in_db("mario@test.com", RoleEnum.OPERATORE, "SecurePass123!")
        _, _, access = await self.login(client)

        user, previous = await set_role_in_db("mario@test.com", RoleEnum.LETTURA)
        assert (user.role, previous) == ("lettura", "operatore")
        assert (await self.me(client, access)).json()["role"] == "lettura"
        response = await client.post(
            "/api/v1/suppliers", json={"name": "X"}, headers={"Authorization": f"Bearer {access}"}
        )
        assert response.status_code == 403

    async def test_last_active_admin_is_protected(self, db_session):
        """L'unico admin attivo non si disattiva e non si declassa; un admin disattivato non conta."""
        await create_user_in_db("capo@test.com", RoleEnum.ADMIN, "SecurePass123!")
        await create_user_in_db("ex@test.com", RoleEnum.ADMIN, "SecurePass123!")
        await set_active_in_db("ex@test.com", False)

        with pytest.raises(UserCommandError, match="unico amministratore attivo"):
            await set_active_in_db("capo@test.com", False)
        with pytest.raises(UserCommandError, match="unico amministratore attivo"):
            await set_role_in_db("capo@test.com", RoleEnum.OPERATORE)
        capo = (await db_session.execute(select(User).where(User.username == "capo@test.com"))).scalar_one()
        assert (capo.is_active, capo.role) == (True, "admin")

        # Con un secondo admin attivo si può.
        await set_active_in_db("ex@test.com", True)
        user, _ = await set_role_in_db("capo@test.com", RoleEnum.OPERATORE)
        assert user.role == "operatore"

    async def test_user_found_by_email_and_unknown_user(self, admin_user):
        """Si accetta anche l'email quando è diversa dal nome utente; un utente sconosciuto è un errore."""
        user = await set_password_in_db("admin@example.com", "NuovaPass456!")
        assert user.username == "admin"
        for operation in (
            set_password_in_db("nessuno@test.com", "NuovaPass456!"),
            set_role_in_db("nessuno@test.com", RoleEnum.ADMIN),
            set_active_in_db("nessuno@test.com", False),
        ):
            with pytest.raises(UserCommandError, match="utente sconosciuto: nessuno@test.com"):
                await operation

    def test_parse_role(self):
        """Nomi dell'app e nomi inglesi di create-user."""
        assert parse_role("Operatore ") == parse_role("operator") == RoleEnum.OPERATORE
        assert parse_role("lettura") == parse_role("viewer") == RoleEnum.LETTURA
        assert parse_role("admin") == RoleEnum.ADMIN
        assert parse_role("capo") is None


class TestUserCommandLine:
    """I comandi come li lancia chi amministra: argomenti, messaggi e codici di uscita."""

    @pytest.fixture
    def cli(self, monkeypatch, capsys):
        """cli(argomenti, input=[...], passwords=[...]) -> (codice, output); input finito = EOF."""
        def run(*args, inputs=(), passwords=()):
            answers = {"input": list(inputs), "getpass": list(passwords)}

            def answer(kind):
                def read(prompt=""):
                    if not answers[kind]:
                        raise EOFError
                    return answers[kind].pop(0)
                return read

            monkeypatch.setattr("builtins.input", answer("input"))
            monkeypatch.setattr("getpass.getpass", answer("getpass"))
            monkeypatch.setattr(sys, "argv", ["app.cli", *args])
            with pytest.raises(SystemExit) as exit_info:
                main()
            captured = capsys.readouterr()
            output = captured.out + captured.err
            for password in passwords:
                assert password not in output
            assert "$2b$" not in output
            return exit_info.value.code, output
        return run

    def test_create_existing_user_says_nothing_changed(self, cli):
        """create-user su un nome già presente: errore esplicito, password e ruolo di prima."""
        code, out = cli("create-user", inputs=["mario@test.com", "operatore"], passwords=["SecurePass123!"] * 2)
        assert code == 0, out
        assert "creato con ruolo operatore" in out

        # Non chiede nemmeno ruolo e password: con l'input finito sarebbe "Operazione annullata".
        code, out = cli("create-user", "mario@test.com")
        assert code == 1
        assert "esiste già (operatore, attivo)" in out
        assert "NON sono stati cambiati" in out

    def test_list_users(self, cli):
        assert cli("list-users") == (0, "Nessun utente.\n")
        asyncio.run(self._seed())
        code, out = cli("list-users")
        assert code == 0
        lines = [line.split() for line in out.splitlines()]
        assert lines[0] == ["UTENTE", "RUOLO", "STATO", "CREATO", "IL"]
        assert [line[:3] for line in lines[1:]] == [
            ["capo@test.com", "admin", "attivo"],
            ["mario@test.com", "operatore", "disattivato"],
        ]
        assert all(len(line[3]) == len("27/12/2026") for line in lines[1:])

    def test_set_password(self, cli):
        asyncio.run(self._seed())
        code, out = cli("set-password", "mario@test.com", passwords=["NuovaPass456!"] * 2)
        assert code == 0, out
        assert "Password di mario@test.com cambiata" in out
        assert "è disattivato" in out
        code, out = cli("set-password", "mario@test.com", passwords=["NuovaPass456!", "diversa12"])
        assert (code, "non coincidono" in out) == (1, True)
        code, out = cli("set-password", inputs=["mario@test.com"], passwords=["abc12", "abc12"])
        assert (code, "troppo corta" in out) == (1, True)
        # Utente sconosciuto: errore prima di chiedere la password.
        code, out = cli("set-password", "nessuno@test.com")
        assert (code, "utente sconosciuto: nessuno@test.com" in out) == (1, True)
        # Nessuna password digitata (Ctrl-D).
        code, out = cli("set-password", "mario@test.com")
        assert (code, "Operazione annullata" in out) == (1, True)

    @pytest.mark.parametrize("command, typed", [
        (["set-password", "mario@test.com"], ""),
        (["create-user"], "nuovo@test.com\noperatore\n"),
    ])
    def test_password_refused_without_a_terminal(self, cli, migrated_database, command, typed):
        """ssh senza -t, pipe: la password digitata si vedrebbe, quindi non viene nemmeno letta."""
        asyncio.run(self._seed())
        env = {**os.environ, "DATABASE_URL": migrated_database, "ENVIRONMENT": "test",
               "JWT_SECRET": "test-secret-key-for-testing-only-32chars"}
        # start_new_session: nessun terminale nemmeno in /dev/tty, come nel container.
        result = subprocess.run(
            [sys.executable, "-m", "app.cli", *command], cwd=Path(__file__).resolve().parents[1], env=env,
            input=typed + "NuovaPass456!\n" * 2, capture_output=True, text=True, start_new_session=True,
        )
        assert result.returncode == 1, result.stdout + result.stderr
        assert "serve un terminale" in result.stderr and "ssh -t" in result.stderr
        assert "Password input may be echoed" not in result.stderr
        assert "nuovo@test.com" not in cli("list-users")[1]

    def test_set_role_disable_enable(self, cli):
        asyncio.run(self._seed())
        code, out = cli("set-role", "mario@test.com", "capo")
        assert (code, "ruolo non valido: capo" in out) == (1, True)
        code, out = cli("set-role", inputs=["mario@test.com", "lettura"])
        assert (code, "da operatore a lettura" in out) == (0, True)
        code, out = cli("set-role", "mario@test.com", "lettura")
        assert (code, "ha già il ruolo lettura" in out) == (0, True)
        code, out = cli("enable-user", "mario@test.com")
        assert (code, "riattivato" in out) == (0, True)
        code, out = cli("disable-user", "mario@test.com")
        assert (code, "non può più entrare" in out) == (0, True)
        code, out = cli("disable-user", "mario@test.com")
        assert (code, "è già disattivato" in out) == (0, True)
        code, out = cli("disable-user", "capo@test.com")
        assert (code, "unico amministratore attivo" in out) == (1, True)
        code, out = cli("enable-user", inputs=["  "])
        assert (code, "utente obbligatorio" in out) == (1, True)

    def test_database_down(self, cli, monkeypatch):
        """Database spento: messaggio breve, nessun dettaglio della connessione, codice 2."""
        async def unreachable(*_):
            raise ConnectionRefusedError("postgresql://inventory:segreto@db")

        monkeypatch.setattr("app.cli.list_users_in_db", unreachable)
        code, out = cli("list-users")
        assert code == 2
        assert "database sia avviato" in out
        assert "segreto" not in out

    @staticmethod
    async def _seed():
        """Un admin attivo e un operatore disattivato (event loop proprio, connessioni chiuse)."""
        import app.database as database

        await create_user_in_db("capo@test.com", RoleEnum.ADMIN, "SecurePass123!")
        await create_user_in_db("mario@test.com", RoleEnum.OPERATORE, "SecurePass123!")
        await set_active_in_db("mario@test.com", False)
        assert len(await list_users_in_db()) == 2
        await database.engine.dispose()
