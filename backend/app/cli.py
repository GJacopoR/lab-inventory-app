"""Comandi CLI per l'amministrazione del backend.

Uso:
    cd backend
    .venv/bin/python -m app.cli create-user

Questo modulo NON avvia il server uvicorn. È un'utilità a riga di comando
per creare un utente nel database configurato, con password inserita
manualmente e mai stampata a video.
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import sys

from app.auth.security import hash_password
from app.models import RoleEnum

MIN_PASSWORD_LENGTH = 8

ROLE_MAP = {
    "admin": RoleEnum.ADMIN,
    "operator": RoleEnum.OPERATORE,
    "viewer": RoleEnum.LETTURA,
}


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


def run_create_user_interactive() -> int:
    """Flusso interattivo per la creazione utente.

    Restituisce il codice di uscita (0 successo, 1 errore).
    """
    email = input("Email: ").strip()
    if not email:
        print("Errore: email obbligatoria.", file=sys.stderr)
        return 1

    role_input = input(f"Role ({', '.join(ROLE_MAP)}): ").strip().lower()
    if role_input not in ROLE_MAP:
        print(f"Errore: ruolo non valido: {role_input}", file=sys.stderr)
        return 1
    role = ROLE_MAP[role_input]

    password1 = getpass.getpass("Password: ")
    password2 = getpass.getpass("Conferma password: ")

    try:
        validate_passwords(password1, password2)
    except ValueError as exc:
        print(f"Errore: {exc}", file=sys.stderr)
        return 1

    success_user = asyncio.run(create_user_in_db(email, role, password1))
    return 0 if success_user is not None else 1


def main() -> None:
    parser = argparse.ArgumentParser(
        prog="app.cli", description="Comandi di amministrazione backend"
    )
    subparsers = parser.add_subparsers(dest="command")
    subparsers.add_parser("create-user", help="Crea un nuovo utente")

    args = parser.parse_args()

    if args.command == "create-user":
        sys.exit(run_create_user_interactive())
    else:
        parser.print_help()
        sys.exit(1)


if __name__ == "__main__":
    main()
