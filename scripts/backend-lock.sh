#!/usr/bin/env bash
# Rigenera backend/requirements.lock da backend/requirements.txt (PR-11, audit D27).
#
# Uso: scripts/backend-lock.sh
#
# Installa requirements.txt in un container usa e getta con la stessa immagine Python del
# backend (default python:3.12-slim-bookworm, variabile BACKEND_PY_IMAGE) e scrive le versioni
# risultanti, dipendenze indirette comprese, in backend/requirements.lock. Il lockfile si usa
# come vincolo: pip install -r requirements.txt -c requirements.lock (immagine Docker, CI,
# venv E2E). Dopo la rigenerazione: scripts/backend-audit.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${BACKEND_PY_IMAGE:-python:3.12-slim-bookworm}"
LOCK="$ROOT/backend/requirements.lock"
TMP="$LOCK.tmp.$$"
trap 'rm -f -- "$TMP"' EXIT

command -v docker >/dev/null 2>&1 || { echo "Errore: serve Docker." >&2; exit 1; }
{
  echo "# Generato da scripts/backend-lock.sh con $IMAGE: non modificare a mano."
  echo "# Vincoli di tutte le dipendenze del backend: pip install -r requirements.txt -c requirements.lock"
  docker run --rm -v "$ROOT/backend/requirements.txt:/src/requirements.txt:ro" "$IMAGE" sh -c '
    pip install -q --disable-pip-version-check --root-user-action=ignore -r /src/requirements.txt >&2
    pip freeze --all --exclude pip --exclude setuptools --exclude wheel' | tr -d '\r'
} > "$TMP"
[ "$(grep -vc '^#' "$TMP")" -gt 10 ] || { echo "Errore: lockfile vuoto o incompleto." >&2; exit 1; }
mv -- "$TMP" "$LOCK"
echo "Scritto $LOCK ($(grep -vc '^#' "$LOCK") pacchetti, $IMAGE)."
