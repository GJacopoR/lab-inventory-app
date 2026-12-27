"""Application configuration via Pydantic Settings."""
from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import Field, field_validator
from typing import Optional, List, Union
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError, available_timezones


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # Database
    database_url: str = Field(
        default="postgresql+asyncpg://postgres:postgres@localhost:5432/inventory",
        description="PostgreSQL connection URL",
    )

    # JWT
    jwt_secret: str = Field(
        default="",
        description="Secret key for JWT signing (required in production)",
    )
    jwt_algorithm: str = Field(default="HS256", description="JWT algorithm")
    access_token_expire_minutes: int = Field(default=15, description="Access token lifetime in minutes")
    refresh_token_expire_days: int = Field(default=7, description="Refresh token lifetime in days")

    # Security
    bcrypt_rounds: int = Field(default=12, description="bcrypt cost factor")
    cookie_secure: bool = Field(default=True, description="Secure cookie flag (HTTPS)")
    cookie_samesite: str = Field(default="lax", description="Cookie SameSite policy")
    cookie_domain: str = Field(default="", description="Cookie domain (empty for host-only)")

    # Limite ai tentativi di login falliti (PR-11, audit D28), contati in memoria in ogni worker.
    login_max_failures_per_user: int = Field(
        default=10, description="Login falliti ammessi per coppia (IP, utente) nella finestra"
    )
    login_max_failures_per_ip: int = Field(
        default=50, description="Login falliti ammessi per IP nella finestra"
    )
    login_failure_window_seconds: int = Field(
        default=900, description="Finestra dei login falliti, in secondi"
    )
    # Etichette delle preparazioni (PR-12a, Q-R4/Q-R8): impostazioni dell'installazione.
    label_plant_code: str = Field(
        default="", max_length=50, description="Codice dello stabilimento stampato in etichetta"
    )
    lot_code_prefix: str = Field(
        default="L",
        max_length=10,
        pattern=r"^[A-Za-z0-9-]*$",
        description="Prefisso dei codici lotto delle preparazioni (<prefisso>AAAAMMGG-NN)",
    )
    lab_timezone: str = Field(
        default="Europe/Rome",
        description="Fuso orario del laboratorio (nome IANA): decide che giorno è oggi (D43, app/lab_time.py)",
    )

    # Tolleranza per refresh concorrenti da più schede (PR-11, audit D28): un refresh token
    # appena ruotato, ripresentato entro questi secondi, non attiva la revoca di tutte le sessioni.
    refresh_reuse_grace_seconds: int = Field(
        default=30, description="Secondi di tolleranza per il riuso di un refresh token appena ruotato"
    )

    # Application
    app_host: str = Field(default="0.0.0.0", description="Server host")
    app_port: int = Field(default=8009, description="Server port")
    environment: str = Field(default="development", description="Environment: development, production")

    # Trusted hosts for TrustedHostMiddleware
    trusted_hosts: List[str] = Field(
        default=["localhost", "127.0.0.1", "test"],
        description="Allowed host headers (comma-separated)",
    )

    # CORS allowed origins
    cors_origins: List[str] = Field(
        default=["http://localhost:5173", "http://127.0.0.1:5173"],
        description="Allowed CORS origins (comma-separated)",
    )

    # OCR (external service, not loaded in M1A tests)
    ocr_service_url: str = Field(
        default="http://127.0.0.1:8008",
        description="OCR service URL for extraction proxy and readiness check",
    )
    ocr_timeout_seconds: float = Field(default=5.0, description="OCR service health check timeout")
    ocr_extract_timeout_seconds: float = Field(
        default=60.0,
        description="OCR extraction request timeout in seconds",
    )

    # File caricati (PR-10a, audit D17): vuoto = backend/app/api/uploads (compatibilità).
    upload_dir: str = Field(
        default="",
        description="Cartella dei documenti caricati (UPLOAD_DIR); vuota = backend/app/api/uploads",
    )

    @field_validator("cookie_samesite")
    @classmethod
    def validate_cookie_samesite(cls, v: str) -> str:
        allowed = {"lax", "strict", "none"}
        v_lower = v.lower()
        if v_lower not in allowed:
            raise ValueError(f"cookie_samesite must be one of {allowed}")
        return v_lower

    @field_validator("environment")
    @classmethod
    def validate_environment(cls, v: str) -> str:
        allowed = {"development", "production", "test"}
        v_lower = v.lower()
        if v_lower not in allowed:
            raise ValueError(f"environment must be one of {allowed}")
        return v_lower

    @field_validator("lab_timezone")
    @classmethod
    def validate_lab_timezone(cls, v: str) -> str:
        """Controllato all'avvio: con un fuso illeggibile le date delle etichette sarebbero sbagliate."""
        name = v.strip()
        try:
            ZoneInfo(name)
        except (ZoneInfoNotFoundError, ValueError, OSError):
            if not available_timezones():
                raise ValueError(
                    "LAB_TIMEZONE: nel sistema mancano i dati dei fusi orari (pacchetto di sistema tzdata)"
                ) from None
            raise ValueError(
                f"LAB_TIMEZONE: fuso orario {v!r} sconosciuto, usare un nome come Europe/Rome"
            ) from None
        return name

    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, v: Union[str, List[str]]) -> List[str]:
        if isinstance(v, str):
            return [origin.strip() for origin in v.split(",") if origin.strip()]
        return v

    @field_validator("trusted_hosts", mode="before")
    @classmethod
    def parse_trusted_hosts(cls, v: Union[str, List[str]]) -> List[str]:
        if isinstance(v, str):
            return [host.strip() for host in v.split(",") if host.strip()]
        return v


settings = Settings()