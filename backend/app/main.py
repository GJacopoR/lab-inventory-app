"""FastAPI application entry point."""
import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from app.api.v1 import api_router
from app.api.v1.health import router as health_router
from app.config import settings
from app.database import close_db, engine
from app.logging_config import RequestLogMiddleware, configure_logging
from app.startup_checks import check_jwt_secret, warn_if_schema_outdated

configure_logging()  # D26: data, id della richiesta, nessun dato personale
logger = logging.getLogger("app")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup. Lo schema si crea solo con Alembic (niente create_all, audit D11).
    check_jwt_secret(settings)  # D12: fuori dai test rifiuta l'avvio con segreto debole
    await warn_if_schema_outdated(engine)  # D11: solo avviso, l'avvio prosegue
    yield
    # Shutdown
    await close_db()


app = FastAPI(
    title="Lab Inventory API",
    description="Backend API for Lab Inventory PWA",
    version="0.1.0",
    lifespan=lifespan,
)

# Proxy headers middleware (must be first to correctly parse X-Forwarded-* headers)
app.add_middleware(ProxyHeadersMiddleware, trusted_hosts="*")

# Trusted host middleware (validates Host header) - skip in test environment
if settings.environment != "test":
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.trusted_hosts)

# CORS for frontend (configured via env)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)

# Ultimo aggiunto = più esterno: id della richiesta e riga di accesso per ogni risposta (D26).
app.add_middleware(RequestLogMiddleware)


@app.exception_handler(IntegrityError)
async def integrity_error_handler(request: Request, exc: IntegrityError) -> JSONResponse:
    """Violazione di vincolo DB non gestita dall'endpoint (audit D09).

    La sessione viene annullata da get_db (rollback). La risposta è 409 senza testo SQL,
    nomi di tabelle o vincoli; il dettaglio tecnico resta solo nel log del server.
    """
    logger.warning(
        "IntegrityError su %s %s: %s", request.method, request.url.path, type(exc.orig).__name__ if exc.orig else "?"
    )
    return JSONResponse(
        status_code=status.HTTP_409_CONFLICT,
        content={
            "detail": {
                "code": "integrity_conflict",
                "message": "Operazione non consentita: i dati sono in conflitto con dati esistenti o collegati.",
            }
        },
    )


# Health probes at root (standard k8s/Docker convention)
app.include_router(health_router)

# API v1 routes
app.include_router(api_router)


@app.get("/")
async def root():
    return {"message": "Lab Inventory API", "version": "0.1.0"}