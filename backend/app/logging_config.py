"""Log del backend (audit D26).

Ogni riga: data e ora con fuso, livello, logger, id della richiesta, messaggio. Una riga di accesso
per richiesta, scritta da RequestLogMiddleware al posto di quella di uvicorn:

    2026-12-27T14:32:05.123+00:00 INFO app.access [4f0c...] GET /api/v1/products 200 12 ms utente=3

Niente dati personali: mai query string (le ricerche contengono nomi), corpo, header, cookie, token,
nome utente, e-mail o indirizzo IP. L'utente è solo un id. Dei controlli di salute riusciti
(/health, /ready: uno ogni 15 s) non si scrive nulla; di quelli falliti sì, compresi quelli scaduti:
chi controllava ha chiuso la connessione prima della risposta.
"""
from __future__ import annotations

import logging
import re
import time
import traceback
import uuid
from contextvars import ContextVar
from datetime import datetime
from typing import List, Optional
from urllib.parse import quote

from starlette.datastructures import Headers, MutableHeaders
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

access_logger = logging.getLogger("app.access")

REQUEST_ID_HEADER = "X-Request-ID"
# nginx manda 32 cifre esadecimali ($request_id). Un valore diverso arriva dal client: finisce nei
# log e nella risposta, quindi si accetta solo in questa forma.
_REQUEST_ID = re.compile(r"[A-Za-z0-9_-]{8,64}")
_PROBES = ("/health", "/ready")
_MAX_PATH = 200

# Dati della richiesta in corso: {"id": str, "user": Optional[int]}.
_request: ContextVar[Optional[dict]] = ContextVar("inventory_request", default=None)


def log_user(user_id: int) -> None:
    """Associa l'utente (solo l'id) alla riga di accesso della richiesta in corso."""
    current = _request.get()
    if current is not None:
        current["user"] = user_id


def _exception_lines(exc: Optional[BaseException]) -> List[str]:
    """Traceback senza i messaggi delle librerie: quelli di database e validazione riportano i
    valori inviati dall'utente. Il tipo dell'errore e le righe di codice restano."""
    chain: List[BaseException] = []
    while exc is not None and exc not in chain:
        chain.append(exc)
        exc = exc.__cause__ or (None if exc.__suppress_context__ else exc.__context__)
    lines: List[str] = []
    for item in reversed(chain):
        lines.append("Traceback (most recent call last):")
        for frame in traceback.format_tb(item.__traceback__):
            lines.extend(frame.rstrip("\n").split("\n"))
        kind = type(item)
        builtin = kind.__module__ == "builtins"
        lines.append(f"{kind.__name__}: {item}" if builtin else f"{kind.__module__}.{kind.__name__}")
    return lines


class LineFormatter(logging.Formatter):
    """Intestazione su ogni riga, anche nei traceback e nei messaggi con a capo."""

    def format(self, record: logging.LogRecord) -> str:
        current = _request.get()
        when = datetime.fromtimestamp(record.created).astimezone().isoformat(timespec="milliseconds")
        head = f"{when} {record.levelname} {record.name} [{current['id'] if current else '-'}]"
        lines = record.getMessage().splitlines() or [""]
        if record.exc_info and record.exc_info[1] is not None:
            lines += [part for line in _exception_lines(record.exc_info[1]) for part in line.splitlines()]
        return "\n".join(f"{head} {line}" for line in lines)


class _BackendHandler(logging.StreamHandler):
    """Handler unico del processo (tipo dedicato: riconoscibile se si configura due volte)."""


def configure_logging() -> None:
    """Una sola configurazione per processo, chiamata da app.main.

    uvicorn configura i suoi logger prima di importare l'app, in ogni worker: qui si tolgono i suoi
    handler, così le sue righe prendono lo stesso formato e quelle di accesso non sono doppie. Il
    comando di avvio non cambia.
    """
    root = logging.getLogger()
    if not any(isinstance(h, _BackendHandler) for h in root.handlers):
        handler = _BackendHandler()
        handler.setFormatter(LineFormatter())
        root.addHandler(handler)
    root.setLevel(logging.WARNING)  # librerie: solo avvisi (httpx scriverebbe ogni URL chiamato)
    logging.getLogger("app").setLevel(logging.INFO)

    for name in ("uvicorn", "uvicorn.error"):
        logger = logging.getLogger(name)
        logger.handlers.clear()
        logger.propagate = True
        logger.setLevel(logging.INFO)
    # Senza handler uvicorn non scrive righe di accesso (come con --no-access-log).
    uvicorn_access = logging.getLogger("uvicorn.access")
    uvicorn_access.handlers.clear()
    uvicorn_access.propagate = False
    # In sviluppo SQLAlchemy (echo) aggiunge un handler suo: le righe SQL uscirebbero due volte.
    logging.getLogger("sqlalchemy.engine.Engine").handlers.clear()


async def _client_gone(scope: Scope, receive: Receive) -> bool:
    """True se chi ha fatto la richiesta ha già chiuso la connessione (senza attese).

    Va chiamata prima di inviare la risposta (dopo, uvicorn dice sempre "disconnesso") e solo per i
    controlli di salute: consuma i messaggi in arrivo, cioè il corpo. Il primo può essere il corpo
    vuoto della GET, quindi si guarda due volte.
    """
    request = Request(scope, receive)
    return await request.is_disconnected() or await request.is_disconnected()


class RequestLogMiddleware:
    """Id della richiesta, riga di accesso ed errori non gestiti.

    ASGI puro (non BaseHTTPMiddleware): upload e file passano a pezzi, senza essere trattenuti.
    Va aggiunto per ultimo, quindi è il più esterno: vede anche le risposte degli altri middleware.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        received = Headers(scope=scope).get(REQUEST_ID_HEADER, "")
        request_id = received if _REQUEST_ID.fullmatch(received) else uuid.uuid4().hex
        # Codificato: un percorso con un a capo non può scrivere una riga finta.
        path = quote(scope["path"], safe="/:@-._~!$&'()*+,;=")[:_MAX_PATH]
        current = {"id": request_id, "user": None}
        token = _request.set(current)
        started = time.perf_counter()
        status: Optional[int] = None
        expired = False  # controllo di salute scaduto: la risposta non è arrivata a nessuno

        async def send_with_id(message: Message) -> None:
            nonlocal status, expired
            if message["type"] == "http.response.start":
                status = message["status"]
                expired = path in _PROBES and await _client_gone(scope, receive)
                MutableHeaders(scope=message)[REQUEST_ID_HEADER] = request_id
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        except Exception:
            # Non si rilancia: uvicorn scriverebbe lo stesso traceback una seconda volta.
            access_logger.exception("Errore non gestito su %s %s", scope["method"], path)
            if status is None:
                response = JSONResponse(
                    {"detail": "Errore interno del server.", "request_id": request_id}, status_code=500
                )
                await response(scope, receive, send_with_id)
        finally:
            if path not in _PROBES or status is None or status >= 400 or expired:
                access_logger.log(
                    logging.WARNING if status is None or status >= 500 or expired else logging.INFO,
                    "%s %s %s %d ms utente=%s%s",
                    scope["method"],
                    path,
                    status if status is not None else "-",
                    round((time.perf_counter() - started) * 1000),
                    current["user"] if current["user"] is not None else "-",
                    " (scaduto: connessione chiusa prima della risposta)" if expired else "",
                )
            _request.reset(token)
