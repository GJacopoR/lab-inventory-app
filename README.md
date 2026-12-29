# Lab Inventory PWA

A Progressive Web App for kitchen/lab inventory, recipes and labels. Data lives on the lab server (FastAPI + PostgreSQL): without the server the app cannot read or save anything.

## Tech Stack

- **React 18** + **TypeScript** + **Vite**
- **Dexie.js** (IndexedDB wrapper) for the read-only cache and the old local data to migrate
- **Tailwind CSS** for styling
- **React Router v6** for navigation
- **vite-plugin-pwa** for service worker and manifest

## Avvio rapido (rilascio in LAN)

Sul server (Docker attivo, checkout su un tag di rilascio), un solo punto d'ingresso:

```bash
./inventory install --server-name <nome o IP>   # solo la prima volta
./inventory start                               # avvia, aspetta /ready, stampa URL e versione
./inventory status                              # salute, versione, URL, ultimo backup, disco
./inventory doctor                              # IP, porte, memoria Docker, umask, certificato, restart policy
./inventory logs backend                        # log di un servizio
./inventory backup                              # backup adesso
./inventory backup-schedule                     # macOS: piano del backup pianificato (install per attivarlo)
./inventory update v1.2.0                       # update con backup, check-data, migrazione e rollback automatico
./inventory users                               # utenti: elenco, nuovo, password, ruolo, disattiva
./inventory stop
```

Cartella di stato fuori dal checkout: `echo <cartella> > .inventory-state` (o `--state-dir`).
Guida completa: [`docs/release/lan-install.md`](docs/release/lan-install.md) §0.

## Development

```bash
npm install          # Install dependencies
npm run dev          # Start dev server at http://localhost:5173
```

## E2E Test Commands

| Command | Description |
|---------|-------------|
| `npm run test:e2e:e2e` | `chromium-e2e` project (13 specs) plus the `mobile-iphone` (WebKit) and `mobile-android` (Chromium) viewports for `inventory-mobile.spec.ts`, `label-print.spec.ts`, `documents-open-file.spec.ts` and `documents-ocr-photos.spec.ts` (the desktop project includes the documents upload → OCR → review → create-lots flow against the real OCR service) against an already running E2E stack, via `playwright.e2e.config.ts` (no `webServer`, never touches demo port 5173) |
| `npm run e2e:up` | Cold, idempotent bootstrap: checks Docker (stops with a clear message if it is not running, never launches Docker Desktop), runs `e2e:env:up` if needed, starts E2E PostgreSQL, OCR container, migrations, backend and frontend |
| `npm run e2e:start` | Start isolated E2E stack (PostgreSQL 55433 + OCR 8008 + Backend 8010 + Frontend 5174); child output goes to `tmp/e2e-logs/*.txt` |
| `npm run e2e:status` | Show E2E stack status and health checks (backend, frontend, PostgreSQL, OCR, Docker) |
| `npm run e2e:restart` | Restart entire E2E stack |
| `npm run e2e:restart:backend` | Restart only E2E backend (uvicorn on 8010) |
| `npm run e2e:restart:frontend` | Restart only E2E frontend (Vite on 5174) |
| `npm run e2e:stop` | Stop only tracked E2E processes |
| `npm run e2e:backend:foreground` | Diagnostic E2E backend in foreground on 8011 (same env/DB as 8010, output on the terminal, not tracked; stop with Ctrl+C). Point spec API calls at it with `E2E_BACKEND_URL=http://localhost:8011` |
| `npm run e2e:test` | Start stack, verify health, run every project of `playwright.e2e.config.ts` (`chromium-e2e` and the two mobile viewports) (stack stays up) |
| `npm run e2e:backend:test [-- <pytest args>]` | Backend pytest on the dedicated `inventory_test` database (same PostgreSQL 55433), recreated empty on every run; schema via `alembic upgrade head`, tables truncated before each test. Does not need the backend running and never touches `inventory_e2e`. Without `DATABASE_URL`, `cd backend && pytest` uses testcontainers (Docker) |
| `npm run e2e:db:reset -- --yes-reset-e2e` | Drops and recreates `inventory_e2e`, runs Alembic and the seed (E2E admin user only). Refuses without the flag, on any other database name or port, or while the stack is running. Destructive: run it only on purpose |
| `npm run e2e:db:check` | Read-only data check on `inventory_e2e` against the migration 012 constraints (duplicate lots/SKUs, invalid quantities, types, statuses): counts and sample ids, exit 0 clean / 1 violations. Outside E2E: `cd backend && python -m app.cli check-data` with the target `DATABASE_URL` |
| `npm run e2e:verify` | Full check: tsc, vitest, build, verify:pwa, script tests, stack up, pytest (`inventory_test`), Playwright (`chromium-e2e` and mobile viewports); prints a step/result/duration table, exit code 0/1 |
| `npm run e2e:logs -- <backend\|frontend\|ocr> [-n N]` | Last N lines (default 100) of the stack logs with secrets redacted (passwords, tokens, JWT, cookies, URL credentials) |
| `npm run e2e:soak -- --minutes 30` | Frontend stability check: periodic HMR updates on 5174 (only touches the mtime of `src/index.css`) |
| `npm run check:secrets-tracked` | List names/count of git-tracked `.env*` files without reading them; exit 1 if a non-`.example` one is tracked |
| `npm run test:scripts` | Unit tests of the tooling scripts (`node:test`, e.g. log redaction) |
| `npm run e2e:env:up` | Create isolated E2E environment (`.env.e2e`, DB, user) |
| `npm run e2e:serve` | Legacy: start E2E stack without PID tracking |

### Backend: secret and schema rules

- Outside `ENVIRONMENT=test` the backend refuses to start if `JWT_SECRET` is empty or shorter than 32 characters (`openssl rand -hex 32`).
- The schema is created and upgraded only with Alembic (`alembic upgrade head`); the backend no longer runs `create_all` at startup and logs a warning when the DB is not at the latest revision.
- Uploaded documents go to `UPLOAD_DIR` (empty = `backend/app/api/uploads`, the legacy folder); `/ready` returns 503 when the database is down. Details: `docs/documents-api-contract.md` §8.
- Data integrity rules (outbound stock, locked reviews, DB constraints, quantities, 409 error format): `docs/documents-api-contract.md` §7. Details: `docs/runbook-m1b.md`.
- Before upgrading demo or production to migration 012 (DB constraints): backup, then `python -m app.cli check-data`; the migration stops without changes if existing data violates the constraints (`docs/runbook-m1b.md` §7).

### API base URL

`VITE_API_BASE` is the full API base **including** `/api/v1` (default `/api/v1`; E2E stack: `http://localhost:8010/api/v1`). Repository paths are relative to it. The rule is enforced by `src/api/apiUrls.test.ts`; details in `docs/architecture.md`.

### E2E Stack Ports

| Service | Port | Notes |
|---------|------|-------|
| PostgreSQL E2E | 55433 | Container `inventory-e2e-postgres`, db `inventory_e2e` |
| Backend E2E | 8010 | FastAPI uvicorn, tracked by `scripts/e2e-lifecycle.mjs` |
| Frontend E2E | 5174 | Vite dev server, tracked by `scripts/e2e-lifecycle.mjs` |

**Demo ports — fuori perimetro, NON toccare**: PostgreSQL demo 55432, backend demo 8009, frontend demo 5173.

**OCR in E2E**: the documents specs run against the real backend and the real OCR container (`invapp-ocr-service`, started/checked by `ensureOcr`). The former mocked suites (`ocr-journey`, `ocr-isolated`) covered the removed in-browser flow and were deleted with it (audit D07).

**Lifecycle rules**:
- Use `npm run e2e:start` / `e2e:stop` / `e2e:restart:*` to manage the stack.
- Only processes started by `scripts/e2e-lifecycle.mjs` are tracked in `.e2e/state.json` and can be terminated.
- Never use `pkill`, `killall`, or shell `kill` to terminate E2E processes.
- Never terminate untracked processes on E2E ports; report them instead.
- `.e2e/state.json` contains no secrets.

## Quality Gate

```bash
npm run typecheck        # TypeScript check
npm run test             # Unit tests (Vitest)
npm run e2e:venv         # Backend venv for the E2E stack (Python >= 3.11, locked dependencies)
npm run e2e:verify       # Everything, including backend pytest and Playwright (desktop and mobile)
npm run verify:pwa       # Static PWA verification
npm run quality          # Run all: typecheck + test + build + verify:pwa
```

## Build & Deploy

```bash
npm run build      # Build to /dist
GITHUB_PAGES=true npm run build  # Build with /lab-inventory-app/ base path
npm run deploy     # Deploy to GitHub Pages (gh-pages branch) — DISABLED, see below
```

**LAN release (Docker Compose, PR-10b)**: `scripts/lan-install.sh --server-name <name>` builds the `backend` and `web` images (`deploy/lan/`), generates the secrets, starts PostgreSQL, migrations, backend, nginx and OCR, and checks `/ready`; day-to-day operations go through `scripts/lan-compose.sh` (refuses `down -v`), and `scripts/lan-smoke.mjs` runs a smoke test through nginx. Operator guide: [`docs/release/lan-install.md`](docs/release/lan-install.md). Backups (PR-10c): `scripts/lan-backup.sh` (nightly systemd timer installed by `lan-install.sh`, DB + uploads, retention 14 daily + 8 weekly, optional off-site copy via `LAN_BACKUP_COPY_DIR`) and `scripts/lan-restore.sh` (`--check`, `--target-db`, `--replace-live`); `npm run lan:backup-drill` proves backup and restore on a throwaway Compose project. Updates (PR-10d): `scripts/lan-update.sh <tag>` (release tags `vX.Y.Z`; build, backup, `check-data`, migration, switch, automatic rollback if unhealthy), `scripts/lan-rollback.sh` and `scripts/lan-status.sh`; `npm run lan:update-drill` proves update and rollback with a migration.

> **GitHub Pages deploy is disabled** (audit decision Q9, 2026-12-05): the app needs the FastAPI backend, so the static Pages build cannot log in. `.github/workflows/deploy.yml` only runs on manual dispatch. CI (`.github/workflows/ci.yml`) runs typecheck, vitest, build, verify:pwa, the backend tests, the LAN packaging and Playwright (job `e2e`: desktop, iPhone and Android, with a fake OCR service) on PRs and pushes to `dev`/`main`.

## Features

- **Inventory tracking** with lot management and expiry dates
- **Catalog** of products, suppliers and lots: find what is missing and correct it
- **Recipe management** with ingredient lists and preparations
- **Label printing** with preparation-based workflow
- **Traceability** by lot: the lots used in each preparation, and from a supplier's lot to the labels
- **Offline support** via service worker
- **Data backup/restore** for safety
- **Data migration** Dexie (IndexedDB) → PostgreSQL backend (suppliers and products, admin-only)
- **Lots backend-first** (M1B-B-SYNC-3): `/api/v1/lots` CRUD with write-through IndexedDB cache

See `docs/` for detailed documentation.