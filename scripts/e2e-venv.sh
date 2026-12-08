#!/usr/bin/env bash
# Crea o aggiorna il venv del backend per lo stack E2E: backend/.venv-e2e (PR-11, audit D27).
#
# Uso: npm run e2e:venv   (oppure scripts/e2e-venv.sh)
#
# Serve Python >= 3.11 (le versioni corrette di FastAPI, starlette e uvicorn non supportano
# più Python 3.9). L'interprete si sceglie da E2E_PYTHON, altrimenti python3.12 o python3.13 nel
# PATH o nelle cartelle di Homebrew. Installa requirements.txt con i vincoli del lockfile.
# Il lifecycle E2E usa backend/.venv-e2e quando esiste; backend/.venv (quello della demo) non
# viene toccato. Dopo un aggiornamento delle dipendenze: npm run e2e:venv e npm run e2e:restart:backend.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENV="$ROOT/backend/.venv-e2e"

pick_python() {
  local c
  for c in "${E2E_PYTHON:-}" python3.12 python3.13 \
    /opt/homebrew/opt/python@3.12/bin/python3.12 /usr/local/opt/python@3.12/bin/python3.12; do
    [ -n "$c" ] || continue
    if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then
      command -v "$c"
      return 0
    fi
  done
  return 1
}

PY="$(pick_python)" || { echo "Errore: serve Python >= 3.11 (es. brew install python@3.12), oppure E2E_PYTHON=/percorso/python3." >&2; exit 1; }
if [ -x "$VENV/bin/python" ] && ! "$VENV/bin/python" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)'; then
  echo "Errore: $VENV usa un Python < 3.11: rimuovilo a mano e rilancia." >&2
  exit 1
fi
if [ ! -x "$VENV/bin/python" ]; then
  echo "Creo $VENV con $PY ($("$PY" --version))"
  "$PY" -m venv "$VENV"
fi
"$VENV/bin/python" -m pip install -q --disable-pip-version-check --upgrade pip
"$VENV/bin/python" -m pip install -q --disable-pip-version-check \
  -r "$ROOT/backend/requirements.txt" -c "$ROOT/backend/requirements.lock"
echo "Pronto: $VENV ($("$VENV/bin/python" --version), $("$VENV/bin/python" -m pip list --format=freeze 2>/dev/null | grep -c .) pacchetti)."
echo "Lo stack E2E lo usa al prossimo avvio del backend (npm run e2e:restart:backend)."
