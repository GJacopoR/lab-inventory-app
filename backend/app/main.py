"""FastAPI application entry point."""
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from app.api.v1 import api_router
from app.api.v1.health import router as health_router
from app.config import settings
from app.database import close_db, init_db


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup
    await init_db()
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

# Health probes at root (standard k8s/Docker convention)
app.include_router(health_router)

# API v1 routes
app.include_router(api_router)


@app.get("/")
async def root():
    return {"message": "Lab Inventory API", "version": "0.1.0"}