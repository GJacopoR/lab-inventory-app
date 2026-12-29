#!/usr/bin/env bash
# Playwright in CI (audit D63): stesso stack di `npm run e2e:up` (PostgreSQL 55433, OCR 8008,
# backend 8010, frontend 5174) ma usa e getta, con un finto OCR a risposta fissa
# (scripts/lib/ocrStub.mjs). Chiamato solo dal job "e2e" di .github/workflows/ci.yml, che avvia
# PostgreSQL e prepara backend/.venv-e2e. In locale si usa `npm run e2e:verify`.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = "true" ] || { echo "Solo per la CI: in locale usa npm run e2e:verify." >&2; exit 1; }
cd "$(dirname "$0")/.."

# Valori usa e getta di un ambiente effimero: nessun file scritto, nessun segreto reale.
JWT_SECRET="$(openssl rand -hex 32)"
E2E_ADMIN_PASSWORD="$(openssl rand -hex 16)"
export JWT_SECRET E2E_ADMIN_PASSWORD
export E2E_ADMIN_EMAIL="e2e-admin@local.test"
export DATABASE_URL="postgresql+asyncpg://postgres:postgres@127.0.0.1:55433/inventory_e2e"
export ENVIRONMENT=test
# Lo stack è in HTTP: Chromium accetta comunque i cookie Secure su localhost, WebKit su Linux no, e la
# sessione non si riprende dopo una ricarica (prova D62 su iPhone).
export COOKIE_SECURE=false
export CORS_ORIGINS='["http://localhost:5174"]'
export OCR_SERVICE_URL="http://127.0.0.1:8008"
export UPLOAD_DIR="$RUNNER_TEMP/e2e-uploads"
OUT="$RUNNER_TEMP/e2e-output"
mkdir -p "$UPLOAD_DIR" "$OUT"

wait_for() {
  for _ in $(seq 1 60); do
    if curl -fs -o /dev/null --max-time 2 "$2"; then echo "$1 pronto"; return 0; fi
    sleep 1
  done
  echo "$1 non risponde su $2. Ultime righe:" >&2
  tail -n 50 "$OUT/$1.txt" >&2
  return 1
}

PIDS=()
cleanup() { for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done; }
trap cleanup EXIT

node scripts/lib/ocrStub.mjs 8008 > "$OUT/ocr.txt" 2>&1 & PIDS+=($!)
(
  cd backend
  .venv-e2e/bin/alembic upgrade head
  .venv-e2e/bin/python -c "
import asyncio, os
from app.cli import create_user_in_db
from app.models import RoleEnum
asyncio.run(create_user_in_db(os.environ['E2E_ADMIN_EMAIL'], RoleEnum.ADMIN, os.environ['E2E_ADMIN_PASSWORD']))
"
)
(cd backend && exec .venv-e2e/bin/uvicorn app.main:app --host 127.0.0.1 --port 8010) > "$OUT/backend.txt" 2>&1 & PIDS+=($!)
VITE_PORT=5174 VITE_API_BASE=http://localhost:8010/api/v1 GITHUB_PAGES=false \
  node_modules/.bin/vite --host > "$OUT/frontend.txt" 2>&1 & PIDS+=($!)

wait_for ocr http://127.0.0.1:8008/health
wait_for backend http://127.0.0.1:8010/ready
wait_for frontend http://127.0.0.1:5174/

# "Persistenza dopo restart backend" (lots e movements) riavvia il backend con il lifecycle locale,
# che qui non c'è: resta provata da `npm run e2e:verify`.
npx playwright test --config playwright.e2e.config.ts --grep-invert "Persistenza dopo restart backend" "$@"
