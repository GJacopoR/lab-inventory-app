"""Controlli eseguiti all'avvio dell'applicazione (lifespan).

- JWT_SECRET (audit D12): fuori dall'ambiente di test il backend rifiuta l'avvio se il
  segreto è vuoto o più corto di MIN_JWT_SECRET_LENGTH caratteri. Il valore non viene mai
  stampato.
- Revisione dello schema (audit D11): lo schema si crea SOLO con Alembic. All'avvio si
  confronta la revisione del DB con l'ultima delle migrazioni e, se diverse, si scrive un
  avviso nel log senza interrompere l'avvio.
"""
import logging
from pathlib import Path
from typing import Optional, Set

from sqlalchemy import text

from app.config import Settings

logger = logging.getLogger("app.startup")

MIN_JWT_SECRET_LENGTH = 32
BACKEND_DIR = Path(__file__).resolve().parent.parent


class InsecureJwtSecretError(RuntimeError):
    """JWT_SECRET assente o troppo corto in un ambiente non di test."""


def check_jwt_secret(settings: Settings) -> None:
    if settings.environment == "test":
        return
    length = len(settings.jwt_secret or "")
    if length < MIN_JWT_SECRET_LENGTH:
        message = (
            f"JWT_SECRET mancante o troppo corto per l'ambiente '{settings.environment}': "
            f"servono almeno {MIN_JWT_SECRET_LENGTH} caratteri (lunghezza attuale: {length}). "
            "Genera un segreto (es. `openssl rand -hex 32`) e impostalo in JWT_SECRET. Avvio annullato."
        )
        logger.error(message)
        raise InsecureJwtSecretError(message)


def alembic_head_revisions() -> Set[str]:
    """Revisioni head dichiarate dalle migrazioni del repository."""
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return set(ScriptDirectory.from_config(config).get_heads())


async def current_db_revision(engine) -> Optional[str]:
    """Revisione registrata nel DB (tabella alembic_version), None se assente."""
    async with engine.connect() as conn:
        exists = (await conn.execute(text("SELECT to_regclass('alembic_version')"))).scalar()
        if not exists:
            return None
        return (await conn.execute(text("SELECT version_num FROM alembic_version LIMIT 1"))).scalar()


async def warn_if_schema_outdated(engine) -> Optional[str]:
    """Scrive un avviso se il DB non è all'ultima migrazione. Non solleva mai eccezioni.

    Restituisce il messaggio di avviso (None se lo schema è aggiornato), utile ai test.
    """
    try:
        heads = alembic_head_revisions()
        current = await current_db_revision(engine)
    except Exception as exc:  # DB non raggiungibile o migrazioni illeggibili: solo avviso
        message = f"Impossibile verificare la revisione dello schema del DB ({type(exc).__name__})."
        logger.warning(message)
        return message
    if current in heads:
        return None
    if current is None:
        message = (
            "Schema DB non inizializzato con Alembic (tabella alembic_version assente). "
            "Esegui `alembic upgrade head` (nel backend) prima di usare l'applicazione."
        )
    else:
        message = (
            f"Schema DB alla revisione {current}, ultima disponibile {', '.join(sorted(heads))}. "
            "Esegui `alembic upgrade head` (nel backend)."
        )
    logger.warning(message)
    return message
