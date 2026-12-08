"""Cartella dei file caricati (PR-10a, audit D17).

`UPLOAD_DIR` (impostazione `upload_dir`) indica dove il backend salva i documenti caricati.
Vuota = `backend/app/api/uploads`, la cartella storica (compatibilità con demo e installazioni
esistenti). Nel rilascio LAN punta a un volume fuori dal codice, così un aggiornamento non
tocca i file e il backup li include.

Nel DB `documents.storage_path` resta `uploads/<nome>`: si usa solo il nome del file, risolto
dentro la cartella configurata con la protezione dal path traversal.
"""
import os

from app.config import settings

LEGACY_UPLOAD_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "api", "uploads")


class InvalidStoragePath(ValueError):
    """`storage_path` che uscirebbe dalla cartella degli upload."""


def upload_dir() -> str:
    """Cartella assoluta degli upload (letta a ogni chiamata: i test la cambiano)."""
    return os.path.abspath(settings.upload_dir or LEGACY_UPLOAD_DIR)


def ensure_upload_dir() -> str:
    path = upload_dir()
    os.makedirs(path, exist_ok=True)
    return path


def document_file_path(storage_path: str) -> str:
    """Percorso assoluto del file di un documento, sempre dentro `upload_dir()`.

    Rifiuta percorsi con `..` o assoluti e verifica che il percorso risolto (anche seguendo
    eventuali link simbolici) resti nella cartella.
    """
    if not storage_path or ".." in storage_path or storage_path.startswith(("/", "\\")):
        raise InvalidStoragePath(storage_path)
    base = upload_dir()
    full_path = os.path.join(base, os.path.basename(storage_path))
    if not os.path.realpath(full_path).startswith(os.path.realpath(base) + os.sep):
        raise InvalidStoragePath(storage_path)
    return full_path
