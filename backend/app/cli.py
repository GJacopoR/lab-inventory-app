"""Comandi CLI per l'amministrazione del backend.

Uso:
    cd backend
    .venv/bin/python -m app.cli create-user

    .venv/bin/python -m app.cli list-users
    .venv/bin/python -m app.cli set-password [utente]
    .venv/bin/python -m app.cli set-role [utente] [ruolo]
    .venv/bin/python -m app.cli disable-user [utente]
    .venv/bin/python -m app.cli enable-user [utente]

    .venv/bin/python -m app.cli check-data

Questo modulo NON avvia il server uvicorn. È un'utilità a riga di comando
per gestire gli utenti nel database configurato (D54; nel rilascio in LAN:
./inventory users), con password inserita manualmente e mai stampata a video,
e per controllare in sola lettura i dati prima della migrazione 012
(check-data: solo SELECT, nessuna modifica).
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import sys
from datetime import datetime
from typing import Awaitable, Callable

from app.auth.security import hash_password
from app.models import RoleEnum

MIN_PASSWORD_LENGTH = 8

ROLE_MAP = {
    "admin": RoleEnum.ADMIN,
    "operator": RoleEnum.OPERATORE,
    "viewer": RoleEnum.LETTURA,
}


class UserCommandError(Exception):
    """Operazione sugli utenti rifiutata: il messaggio è per chi usa il comando."""


def parse_role(text: str) -> RoleEnum | None:
    """Ruolo dal nome digitato: quello dell'app (admin, operatore, lettura) o di ROLE_MAP."""
    value = text.strip().lower()
    if value in ROLE_MAP:
        return ROLE_MAP[value]
    return next((role for role in RoleEnum if role.value == value), None)


def validate_passwords(password1: str, password2: str) -> None:
    """Valida che le password coincidano e rispettino la lunghezza minima.

    Raises:
        ValueError: se le password non coincidono o sono troppo corte.
    """
    if password1 != password2:
        raise ValueError("Le password non coincidono.")
    if len(password1) < MIN_PASSWORD_LENGTH:
        raise ValueError(
            f"La password è troppo corta (minimo {MIN_PASSWORD_LENGTH} caratteri)."
        )


async def create_user_in_db(email: str, role: RoleEnum, password: str) -> User | None:
    """Crea un utente nel database configurato, o restituisce quello esistente.

    L'operazione è idempotente: se l'email o lo username sono già presenti,
    restituisce l'utente esistente invece di fallire.

    Args:
        email: indirizzo email dell'utente (usato anche come username).
        role: ruolo da assegnare (admin, operator, viewer).
        password: password in testo chiaro (verrà hashata con bcrypt).

    Returns:
        L'oggetto User creato, o l'User già esistente se email/username duplicati.

    Never prints the password.
    """
    from app.database import AsyncSessionLocal
    from sqlalchemy import select
    from app.models import User

    async with AsyncSessionLocal() as session:
        result = await session.execute(select(User).where(User.email == email))
        existing = result.scalar_one_or_none()
        if existing is not None:
            return existing
        result = await session.execute(select(User).where(User.username == email))
        existing = result.scalar_one_or_none()
        if existing is not None:
            return existing

        password_hash = hash_password(password)
        user = User(
            username=email,
            email=email,
            password_hash=password_hash,
            role=role,
            is_active=True,
        )
        session.add(user)
        await session.commit()
        await session.refresh(user)
        return user


async def _find_user(session: AsyncSession, name: str, lock: bool = False) -> User | None:
    """Utente per username (quello del login) o, se nessuno corrisponde, per email."""
    from sqlalchemy import select
    from app.models import User

    for column in (User.username, User.email):
        query = select(User).where(column == name)
        if lock:
            # FOR NO KEY UPDATE: non va in deadlock con un refresh in corso, che inserisce la
            # nuova sessione con la chiave esterna verso l'utente.
            query = query.with_for_update(key_share=True)
        user = (await session.execute(query)).scalar_one_or_none()
        if user is not None:
            return user
    return None


def _unknown_user(name: str) -> UserCommandError:
    return UserCommandError(f"utente sconosciuto: {name}. Controlla il nome nell'elenco degli utenti.")


async def _require_user(session: AsyncSession, name: str) -> User:
    user = await _find_user(session, name, lock=True)
    if user is None:
        raise _unknown_user(name)
    return user


async def _require_other_admin(session: AsyncSession, user: User) -> None:
    """Rifiuta se `user` è l'unico amministratore attivo: nessuno potrebbe più entrare come admin."""
    from sqlalchemy import select
    from app.models import User

    # Righe bloccate: due comandi contemporanei non tolgono ciascuno l'admin dell'altro.
    result = await session.execute(
        select(User.id)
        .where(User.role == RoleEnum.ADMIN.value, User.is_active.is_(True))
        .order_by(User.id)
        .with_for_update(key_share=True)
    )
    if set(result.scalars()) == {user.id}:
        raise UserCommandError(
            f"{user.username} è l'unico amministratore attivo: non cambia nulla. "
            "Prima crea, riattiva o promuovi un altro amministratore."
        )


async def _close_sessions(session: AsyncSession, user: User) -> None:
    """Chiude tutte le sessioni di accesso dell'utente, su ogni dispositivo.

    Le righe si cancellano invece di impostare revoked_at come fa logout-all: un token revocato
    e ripresentato conta come furto (validate_refresh_token) e chiuderebbe anche la sessione
    appena aperta con la password nuova, a ogni dispositivo rimasto con il cookie vecchio.
    """
    from sqlalchemy import delete, select
    from app.models import RefreshSession

    # Prima il blocco: un refresh già in corso finisce e la sua nuova sessione rientra nel DELETE.
    await session.execute(
        select(RefreshSession.id).where(RefreshSession.user_id == user.id).with_for_update()
    )
    await session.execute(
        delete(RefreshSession)
        .where(RefreshSession.user_id == user.id)
        .execution_options(synchronize_session=False)
    )


async def list_users_in_db() -> list[tuple[str, str, bool, datetime]]:
    """(username, ruolo, attivo, creazione) di tutti gli utenti. Mai gli hash delle password."""
    from app.database import AsyncSessionLocal
    from sqlalchemy import select
    from app.models import User

    async with AsyncSessionLocal() as session:
        result = await session.execute(
            select(User.username, User.role, User.is_active, User.created_at).order_by(User.username)
        )
        return [tuple(row) for row in result]


async def get_user_in_db(name: str) -> User | None:
    """L'utente con questo username o questa email, None se non esiste."""
    from app.database import AsyncSessionLocal

    async with AsyncSessionLocal() as session:
        return await _find_user(session, name)


async def set_password_in_db(name: str, password: str) -> User:
    """Cambia la password e chiude tutte le sessioni dell'utente."""
    from app.database import AsyncSessionLocal

    password_hash = hash_password(password)
    async with AsyncSessionLocal() as session:
        user = await _require_user(session, name)
        user.password_hash = password_hash
        await session.flush()
        await _close_sessions(session, user)
        await session.commit()
        return user


async def set_role_in_db(name: str, role: RoleEnum) -> tuple[User, str]:
    """Cambia il ruolo. Restituisce l'utente e il ruolo precedente.

    Le sessioni restano: il ruolo si rilegge dal database a ogni richiesta (get_current_user).
    """
    from app.database import AsyncSessionLocal

    async with AsyncSessionLocal() as session:
        user = await _require_user(session, name)
        previous = RoleEnum(user.role).value
        if role != RoleEnum.ADMIN:
            await _require_other_admin(session, user)
        user.role = role.value
        await session.commit()
        return user, previous


async def set_active_in_db(name: str, active: bool) -> tuple[User, bool]:
    """Attiva o disattiva l'utente. Restituisce l'utente e True se lo stato è cambiato.

    is_active si rilegge a ogni richiesta e a ogni refresh, ma disattivando si chiudono anche le
    sessioni: altrimenti tornerebbero valide riattivando l'utente.
    """
    from app.database import AsyncSessionLocal

    async with AsyncSessionLocal() as session:
        user = await _require_user(session, name)
        changed = user.is_active != active
        if not active:
            await _require_other_admin(session, user)
        user.is_active = active
        await session.flush()
        if not active:
            await _close_sessions(session, user)
        await session.commit()
        return user, changed


async def _with_database(operation: Awaitable):
    """Esegue l'operazione e chiude le connessioni: ogni asyncio.run ha il proprio event loop e
    una connessione rimasta nel pool non funzionerebbe nel successivo."""
    import app.database as database

    # In development il motore stampa le query con i parametri, hash delle password compresi.
    database.engine.echo = False
    try:
        return await operation
    finally:
        await database.engine.dispose()


def _in_database(operation: Awaitable):
    return asyncio.run(_with_database(operation))


def _ask_user(name: str) -> str:
    name = (name or input("Utente (email): ")).strip()
    if not name:
        raise UserCommandError("utente obbligatorio.")
    return name


def _ask_role(text: str) -> RoleEnum:
    names = "admin, operatore, lettura"
    text = (text or input(f"Ruolo ({names}): ")).strip()
    role = parse_role(text)
    if role is None:
        raise UserCommandError(f"ruolo non valido: {text or 'vuoto'}. Ruoli possibili: {names}.")
    return role


def _ask_password(prompt: str) -> str:
    # Senza terminale (ssh senza -t, pipe) getpass leggerebbe da stdin e la password digitata
    # resterebbe visibile sullo schermo di chi la scrive.
    if not sys.stdin.isatty():
        raise UserCommandError(
            "per la password serve un terminale, altrimenti si vedrebbe mentre la digiti: non cambia nulla. "
            "Lancia il comando dal Terminale, senza | o >; da un altro computer usa ssh -t."
        )
    password1 = getpass.getpass(f"{prompt}: ")
    password2 = getpass.getpass("Conferma password: ")
    try:
        validate_passwords(password1, password2)
    except ValueError as exc:
        raise UserCommandError(str(exc)) from None
    return password1


def _run_command(command: Callable[[], None]) -> int:
    """0 = fatto, 1 = rifiutato o annullato, 2 = errore di connessione o query."""
    try:
        command()
    except UserCommandError as exc:
        print(f"Errore: {exc}", file=sys.stderr)
        return 1
    except (EOFError, KeyboardInterrupt):
        print("\nOperazione annullata.", file=sys.stderr)
        return 1
    except Exception as exc:  # noqa: BLE001 - nessun dettaglio di connessione in output
        print(
            f"Errore: comando non eseguito ({type(exc).__name__}). Controlla che il database sia avviato.",
            file=sys.stderr,
        )
        return 2
    return 0


def run_create_user_interactive(email: str = "") -> int:
    """Flusso interattivo per la creazione utente.

    Restituisce il codice di uscita (0 creato, 1 errore o utente già presente, 2 database).
    """
    def command() -> None:
        name = (email or input("Email: ")).strip()
        if not name:
            raise UserCommandError("email obbligatoria.")
        existing = _in_database(get_user_in_db(name))
        if existing is not None:
            state = "attivo" if existing.is_active else "disattivato"
            raise UserCommandError(
                f"l'utente {existing.username} esiste già ({RoleEnum(existing.role).value}, {state}). "
                "Password e ruolo NON sono stati cambiati: per farlo usa set-password e set-role "
                "(./inventory users password, ./inventory users role)."
            )
        role = _ask_role("")
        password = _ask_password("Password")
        user = _in_database(create_user_in_db(name, role, password))
        print(f"Utente {user.username} creato con ruolo {role.value}.")

    return _run_command(command)


def run_list_users() -> int:
    """Elenco degli utenti: username, ruolo, stato e data di creazione."""
    def command() -> None:
        users = _in_database(list_users_in_db())
        if not users:
            print("Nessun utente.")
            return
        width = max([len("UTENTE")] + [len(row[0]) for row in users])
        print(f"{'UTENTE':<{width}}  {'RUOLO':<9}  {'STATO':<11}  CREATO IL")
        for username, role, active, created in users:
            state = "attivo" if active else "disattivato"
            print(f"{username:<{width}}  {RoleEnum(role).value:<9}  {state:<11}  {created:%d/%m/%Y}")

    return _run_command(command)


def run_set_password(name: str = "") -> int:
    """Password nuova dal prompt, due volte. L'utente si controlla prima di chiederla."""
    def command() -> None:
        from app.config import settings

        wanted = _ask_user(name)
        if _in_database(get_user_in_db(wanted)) is None:
            raise _unknown_user(wanted)
        password = _ask_password(f"Nuova password per {wanted}")
        user = _in_database(set_password_in_db(wanted, password))
        print(
            f"Password di {user.username} cambiata. I dispositivi già collegati con questo utente escono "
            f"entro {settings.access_token_expire_minutes} minuti e rientrano solo con la password nuova."
        )
        if not user.is_active:
            print("Attenzione: l'utente è disattivato e non può entrare finché non lo riattivi.")

    return _run_command(command)


def run_set_role(name: str = "", role_text: str = "") -> int:
    def command() -> None:
        wanted = _ask_user(name)
        user, previous = _in_database(set_role_in_db(wanted, _ask_role(role_text)))
        role = RoleEnum(user.role).value
        if previous == role:
            print(f"{user.username} ha già il ruolo {role}: nulla da cambiare.")
            return
        print(
            f"Ruolo di {user.username}: da {previous} a {role}. Vale da subito; sui dispositivi già "
            "collegati i pulsanti si aggiornano ricaricando l'app."
        )

    return _run_command(command)


def run_set_active(active: bool, name: str = "") -> int:
    def command() -> None:
        user, changed = _in_database(set_active_in_db(_ask_user(name), active))
        if not changed:
            print(f"{user.username} è già {'attivo' if active else 'disattivato'}.")
        elif active:
            print(f"{user.username} riattivato: entra con la password che aveva.")
        else:
            print(
                f"{user.username} disattivato: non può più entrare e i dispositivi già collegati sono "
                "esclusi da subito. I dati che ha registrato restano."
            )

    return _run_command(command)


async def check_data_in_db() -> tuple[int, str]:
    """Esegue i controlli di app.data_checks sul DB configurato (DATABASE_URL), in sola lettura.

    Restituisce (numero di violazioni, rapporto testuale). Il rapporto contiene solo il nome
    del database, mai host, utente o password.
    """
    from sqlalchemy.engine import make_url
    from sqlalchemy.ext.asyncio import create_async_engine
    from sqlalchemy.pool import NullPool

    from app.config import settings
    from app.data_checks import format_report, run_checks

    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        async with engine.connect() as conn:
            async with conn.begin():
                report = await run_checks(conn)
                # Sola lettura: la transazione si chiude senza commit.
                await conn.rollback()
    finally:
        await engine.dispose()
    return report.violations, format_report(report, make_url(settings.database_url).database or "?")


def run_check_data() -> int:
    """0 = nessuna violazione, 1 = violazioni trovate, 2 = errore di connessione o query."""
    try:
        violations, report = asyncio.run(check_data_in_db())
    except Exception as exc:  # noqa: BLE001 - nessun dettaglio di connessione in output
        print(f"Errore: controllo dati non eseguito ({type(exc).__name__}).", file=sys.stderr)
        return 2
    print(report)
    return 1 if violations else 0


def main() -> None:
    parser = argparse.ArgumentParser(
        prog="app.cli", description="Comandi di amministrazione backend"
    )
    subparsers = parser.add_subparsers(dest="command")
    subparsers.add_parser("list-users", help="Elenca gli utenti: ruolo, stato, data di creazione")
    for command, text in (
        ("create-user", "Crea un nuovo utente (password chiesta dal prompt)"),
        ("set-password", "Cambia la password (chiesta dal prompt) e chiude le sessioni dell'utente"),
        ("set-role", "Cambia il ruolo di un utente"),
        ("disable-user", "Disattiva un utente e chiude le sue sessioni"),
        ("enable-user", "Riattiva un utente disattivato"),
    ):
        user_parser = subparsers.add_parser(command, help=text)
        user_parser.add_argument("utente", nargs="?", default="", help="Email; se manca viene chiesta")
        if command == "set-role":
            user_parser.add_argument("ruolo", nargs="?", default="", help="admin, operatore o lettura")
    subparsers.add_parser(
        "check-data",
        help="Controlla in sola lettura i dati rispetto ai vincoli della migrazione 012",
    )

    args = parser.parse_args()

    if args.command == "create-user":
        sys.exit(run_create_user_interactive(args.utente))
    elif args.command == "list-users":
        sys.exit(run_list_users())
    elif args.command == "set-password":
        sys.exit(run_set_password(args.utente))
    elif args.command == "set-role":
        sys.exit(run_set_role(args.utente, args.ruolo))
    elif args.command in ("disable-user", "enable-user"):
        sys.exit(run_set_active(args.command == "enable-user", args.utente))
    elif args.command == "check-data":
        sys.exit(run_check_data())
    else:
        parser.print_help()
        sys.exit(1)


if __name__ == "__main__":
    main()
