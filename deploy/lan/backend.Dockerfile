# Immagine del backend FastAPI per il rilascio in LAN (PR-10b, docs/release/lan-install.md).
# Contesto di build: la cartella backend/ (vedi compose.yaml). Il file
# backend.Dockerfile.dockerignore accanto a questo file esclude venv, test, upload e file .env.
#
# Runtime Python fissato come nei job CI "backend" e "migrations" (python:3.12-slim-bookworm, PR-11).
FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    UPLOAD_DIR=/data/uploads

WORKDIR /app

# Solo le dipendenze di esercizio (pytest e testcontainers servono ai test, non al server),
# con le versioni di tutte le dipendenze fissate dal lockfile (PR-11, audit D27).
COPY requirements.txt requirements.lock /tmp/
RUN grep -v -E '^(pytest|testcontainers)' /tmp/requirements.txt > /tmp/requirements-runtime.txt \
    && pip install -r /tmp/requirements-runtime.txt -c /tmp/requirements.lock \
    && rm /tmp/requirements.txt /tmp/requirements.lock /tmp/requirements-runtime.txt

COPY alembic.ini ./
COPY alembic ./alembic
COPY app ./app
# Permessi espliciti: COPY conserva quelli del checkout, che con un umask restrittivo (077)
# sono 600/700 e illeggibili per l'utente app (alembic.ini → "No config file", PR pilota).
RUN chmod -R u=rwX,go=rX /app/alembic.ini /app/alembic /app/app

# Utente senza privilegi; la cartella degli upload è un volume (UPLOAD_DIR, audit D17).
RUN groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --home-dir /app --shell /usr/sbin/nologin app \
    && mkdir -p /data/uploads \
    && chown -R app:app /data
USER app

EXPOSE 8000

# /ready risponde 503 se il DB non risponde (PR-10a, D26); l'OCR spento non lo rende non pronto.
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/ready', timeout=4).status == 200 else 1)"

# Header X-Forwarded-* accettati: il backend è raggiungibile solo dalla rete interna di Compose.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2", "--proxy-headers", "--forwarded-allow-ips", "*"]
