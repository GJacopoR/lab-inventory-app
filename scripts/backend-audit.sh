#!/usr/bin/env bash
# Controllo delle dipendenze del backend (PR-11, audit D27). Usato anche dal job CI "deps-audit".
#
# Uso: scripts/backend-audit.sh
#
# 1. Coerenza: ogni versione fissata in backend/requirements.txt deve comparire identica in
#    backend/requirements.lock (altrimenti: scripts/backend-lock.sh).
# 2. pip-audit (in un container usa e getta, mai installato nel progetto) su tutto il lockfile:
#    esito non zero se c'è una vulnerabilità nota, tranne quelle accettate e motivate in
#    backend/audit-ignore.txt.
# Immagine: BACKEND_PY_IMAGE (default python:3.12-slim-bookworm). Versione di pip-audit fissata
# qui sotto. Il controllo interroga il database pubblico delle vulnerabilità (PyPI/OSV) con i soli
# nomi e versioni dei pacchetti.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${BACKEND_PY_IMAGE:-python:3.12-slim-bookworm}"
PIP_AUDIT_VERSION="2.10.1"
REQ="$ROOT/backend/requirements.txt"
LOCK="$ROOT/backend/requirements.lock"
IGNORE="$ROOT/backend/audit-ignore.txt"

[ -f "$LOCK" ] || { echo "Errore: $LOCK mancante (scripts/backend-lock.sh)." >&2; exit 1; }

# --- 1. requirements.txt e lockfile coerenti --------------------------------------------------
norm() { tr 'A-Z_' 'a-z-' | sed 's/\[[^]]*\]//; s/[[:space:]]//g'; }
missing=0
while IFS= read -r line; do
  pin="$(printf '%s' "$line" | sed 's/#.*//' | norm)"
  case "$pin" in *==*) ;; *) continue ;; esac
  if ! sed 's/#.*//' "$LOCK" | norm | grep -qx -- "$pin"; then
    echo "Errore: $pin (requirements.txt) non è nel lockfile: rigeneralo con scripts/backend-lock.sh." >&2
    missing=1
  fi
done < "$REQ"
[ "$missing" = "0" ] || exit 1
echo "requirements.txt e requirements.lock coerenti."

# --- 2. pip-audit -------------------------------------------------------------------------------
IGNORE_ARGS=""
if [ -f "$IGNORE" ]; then
  IGNORE_ARGS="$(awk '!/^[[:space:]]*#/ && NF { printf "--ignore-vuln %s ", $1 }' "$IGNORE")"
  [ -z "$IGNORE_ARGS" ] || echo "Eccezioni accettate (backend/audit-ignore.txt): $(awk '!/^[[:space:]]*#/ && NF {printf "%s ", $1}' "$IGNORE")"
fi
command -v docker >/dev/null 2>&1 || { echo "Errore: serve Docker." >&2; exit 1; }
docker run --rm -v "$LOCK:/src/requirements.lock:ro" "$IMAGE" sh -c "
  pip install -q --disable-pip-version-check --root-user-action=ignore pip-audit==$PIP_AUDIT_VERSION >&2
  pip-audit -r /src/requirements.lock --no-deps --disable-pip --progress-spinner off --desc on $IGNORE_ARGS"
