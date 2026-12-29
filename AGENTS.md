# AI Coding Assistant Guide

## Project Overview

Lab Inventory PWA - React + TypeScript + Vite + Dexie (IndexedDB) for local-first inventory management. Target deployment: GitHub Pages at `/lab-inventory-app/`.

## Common Commands

See `README.md` for key commands and `docs/runbook.md` for the full command checklist.

## Architecture Map

- **Shell**: `src/components/ui/AuthenticatedShell.tsx` - Flex layout, responsive nav
- **Router**: `src/App.tsx` - Protected routes wrapper
- **Auth**: `src/auth/AuthContext.tsx` - Role-based capabilities (see below)
- **DB**: `src/repositories/db.ts` - 17 Dexie tables, schema v2: 12 local + 5 `cache_*` (see `docs/architecture.md` for schema)
- **Repositories**: `src/repositories/` - productRepository, supplierRepository, lotRepository (backend-first write-through), backupRepository (export/import, validation)
- **PWA config**: `vite.config.mts` - base path via GITHUB_PAGES env var
- **Backup**: `src/repositories/backupRepository.ts` (export/import, validation)
- **Pages**: `src/pages/` - Dashboard, Inventory, Movements, Catalog, Recipes, Labels, Traceability, Settings, Documents, Migration

**Key flows**: See `docs/architecture.md` for diagram of label preview flow.

## Role-Based Permissions

Roles are hierarchical: `lettura` < `operatore` < `admin`.

| Capability | lettura | operatore | admin |
|------------|---------|-----------|-------|
| canRead | ✓ | ✓ | ✓ |
| canCreate | ✗ | ✓ | ✓ |
| canEdit | ✗ | ✓ | ✓ |
| canDelete | ✗ | ✗ | ✓ |
| canAccessSettings | ✗ | ✗ | ✓ |
| canPrintLabels | ✓ | ✓ | ✓ |

**Demo credentials** (for development phase):
- Username: `admin`, `operatore`, or `lettura`
- Password: `password`

**Note**: Demo usernames happen to match role names, but this is temporary. Permissions are derived from the `role` field in the user record, not the username.

L’agente è responsabile del ciclo di vita dell’ambiente E2E locale.

Può:
- avviare, verificare, riavviare e fermare lo stack E2E tramite `scripts/e2e-lifecycle.mjs`;
- usare solo le porte E2E dedicate (PostgreSQL 55433, Backend 8010, Frontend 5174; 8011 solo per il backend diagnostico `e2e:backend:foreground`). Le porte demo (PostgreSQL 55432, Backend 8009, Frontend 5173) non si toccano mai: per questo lo stack E2E si testa solo con `playwright.e2e.config.ts` (nessun `webServer`), mai con `playwright.config.ts`, che avvia `npm run dev` su 5173;
- avviare o riavviare il container OCR `invapp-ocr-service` (porta 8008) tramite il lifecycle (`ensureOcr`: `docker start` o `docker compose up -d` nel repo OCR), senza modificarne il codice;
- terminare esclusivamente i processi figli che ha avviato (tracciati in `.e2e/state.json`, oppure il PID del backend diagnostico 8011 avviato nella sessione);
- usare `child.kill('SIGTERM')` dal gestore di processo E2E;
- leggere i log dello stack **solo** con `npm run e2e:logs -- <backend|frontend|ocr> [-n N]` (output redatto). I file grezzi in `tmp/e2e-logs/` non si leggono direttamente; `.e2e/` e `.env*` restano off-limits.

Non può:
- eseguire `npm run e2e:db:reset` (cancella e ricrea `inventory_e2e`): lo lancia solo l'utente; il DB E2E non si cancella mai su iniziativa dell'agente;
- usare pkill o kill generici da shell;
- toccare servizi demo, produzione o processi non tracciati;
- modificare credenziali reali;
- eseguire push senza approvazione.

### Comandi E2E

| Comando | Descrizione |
|---------|-------------|
| `npm run e2e:up` | Bootstrap a freddo idempotente: verifica Docker (se è spento si ferma con un messaggio; non avvia l'app Docker), esegue `e2e:env:up` se manca l'ambiente, avvia PG E2E, OCR, migrazioni, backend e frontend |
| `npm run e2e:env:up` | Crea ambiente E2E isolato (`.env.e2e`, container PG, DB, utente) |
| `npm run e2e:start` | Avvia e verifica stack (PG 55433 + OCR 8008 + Backend 8010 + Frontend 5174). Log dei figli su file, figli sganciati (`detached` + `unref`) |
| `npm run e2e:status` | Mostra stato e salute dello stack (backend, frontend, PG, OCR, Docker) |
| `npm run e2e:restart` | Riavvia tutto lo stack E2E |
| `npm run e2e:restart:backend` | Riavvia solo il backend E2E (8010) |
| `npm run e2e:restart:frontend` | Riavvia solo il frontend E2E (5174) |
| `npm run e2e:stop` | Ferma solo i processi tracciati |
| `npm run e2e:test` | Avvia stack, verifica salute, esegue tutti i progetti di `playwright.e2e.config.ts`: `chromium-e2e` (13 spec, desktop) più `mobile-iphone` (WebKit, iPhone 13) e `mobile-android` (Chromium, Pixel 7) per `inventory-mobile.spec.ts`, `label-print.spec.ts`, `documents-open-file.spec.ts` e `documents-ocr-photos.spec.ts` |
| `npm run e2e:venv` | Crea o aggiorna `backend/.venv-e2e` (Python >= 3.11, dipendenze di `requirements.txt` con i vincoli di `requirements.lock`). Il lifecycle E2E lo usa quando esiste; `backend/.venv` (demo, Python 3.9) non viene toccato |
| `npm run e2e:backend:test [-- <pytest args>]` | pytest sul database dedicato `inventory_test` (stesso PostgreSQL 55433), ricreato vuoto a ogni esecuzione; schema via `alembic upgrade head`, tabelle svuotate prima di ogni test. Non serve il backend avviato e `inventory_e2e` non viene toccato. Senza `DATABASE_URL` `cd backend && pytest` usa testcontainers |
| `npm run e2e:db:reset -- --yes-reset-e2e` | **Solo l'utente.** Cancella e ricrea `inventory_e2e`, applica Alembic e il seed (solo l'admin E2E). Rifiuta senza il flag, se nome/porta non sono `inventory_e2e`/55433 o se lo stack è acceso |
| `npm run e2e:db:check` | Controllo dati in sola lettura su `inventory_e2e` (vincoli della migrazione 012): conteggi e id di esempio delle violazioni, exit 0 pulito / 1 violazioni. Non modifica dati: con violazioni non si applica la 012 al DB E2E e non si ripulisce nulla senza decisione dell'utente |
| `npm run e2e:backend:migrate` | `alembic upgrade head` sul solo `inventory_e2e` (rifiuta altre porte o nomi DB) |
| `npm run e2e:verify` | Verifica completa: tsc, vitest, build, verify:pwa, test script, stack (`e2e:up`), pytest (`inventory_test`), Playwright (`chromium-e2e`, `mobile-iphone`, `mobile-android`). Tabella finale passo/esito/durata; exit 0 solo se tutto passa. Output dei passi in `tmp/e2e-logs/verify-<passo>.txt` (redatto) |
| `npm run e2e:logs -- <backend\|frontend\|ocr> [-n N]` | Ultime N righe (default 100) dei log, con redazione di password, token, JWT, cookie e credenziali negli URL. Unico canale di lettura dei log per l'agente |
| `npm run e2e:soak -- --minutes 30` | Prova di stabilità del frontend 5174 con aggiornamenti HMR periodici (tocca solo la data di `src/index.css`) |
| `npm run check:secrets-tracked` | Elenca nomi e conteggio dei file `.env*` tracciati da git, senza leggerli; exit 1 se ne trova uno non `.example` |
| `npm run e2e:backend:foreground` | Backend diagnostico in primo piano su 8011 (stesso ambiente e DB del backend 8010, output sul terminale, nessun file, non tracciato). Lo spec `documents-create-lots` lo usa con `E2E_BACKEND_URL=http://localhost:8011` |
| `npm run test:e2e:e2e` | Esegue Playwright (`chromium-e2e` e i progetti mobile, `playwright.e2e.config.ts`) contro lo stack già avviato |

### Stack LAN di prova (PR-10b)

Il rilascio in LAN (Docker Compose, `deploy/lan/`, guida `docs/release/lan-install.md`) si prova su questa macchina solo come progetto separato:
- `scripts/lan-install.sh --server-name localhost --state-dir <cartella fuori dal repo> --project inventory-lan-test --https-port 8443 --http-port 8088 --bind 127.0.0.1 --self-signed --ocr-memory 3500m --no-admin`;
- ogni altra operazione con `scripts/lan-compose.sh --state-dir <cartella> …`, che rifiuta `down -v`/`--volumes`/`--rmi`; i log si leggono con `logs` filtrando credenziali e segreti;
- la cartella di stato (`lan.conf`, `secrets/`, `certs/`) contiene segreti: `secrets/` e le chiavi non si leggono mai;
- il progetto di prova non usa porte né container di demo ed E2E; i suoi volumi `inventory-lan-test_*` si rimuovono solo se creati dall'agente nella stessa sessione, mai quelli di un'installazione reale;
- backup e restore (PR-10c) si provano con `npm run lan:backup-drill` (`scripts/lan-backup-drill.sh`): progetto `*-drill` usa e getta, senza porte pubblicate, che rifiuta di partire se esistono già suoi container o volumi e alla fine rimuove solo quelli creati da sé. Sullo stack di prova si usano `scripts/lan-backup.sh` e `scripts/lan-restore.sh --check`; `--replace-live` mai su un'installazione reale senza richiesta esplicita dell'utente. I backup contengono dati personali e hash delle password: non se ne stampa il contenuto;
- update e rollback (PR-10d) si provano solo con `npm run lan:update-drill` (`scripts/lan-update-drill.sh`), che lavora su un repository temporaneo con tag locali `drill-v*` e su un progetto `*-drill` usa e getta (con `--with-web` porte `127.0.0.1:8445`/`8090`). `scripts/lan-update.sh` e `scripts/lan-rollback.sh` fanno `git checkout` del repository in cui si trovano: mai eseguirli da questo repository né su stati di installazioni reali; i tag di rilascio li crea e li pubblica solo l'utente.

## Mobile vs Desktop Behavior

**Mobile navigation** (`AuthenticatedShell.tsx`):
- Hamburger menu toggles mobile nav panel
- Panel closes on: outside click, Escape key, or navigation
- Logout button visible in mobile nav (was missing before)
- Animated via `animate-slide-down` CSS class

**Desktop navigation**:
- Persistent sidebar on left
- Logout button in sidebar footer
- No animation on nav open/close

## RBAC Enforcement

Permission checks use `useCapabilities()` hook which reads from `AuthContext`. Enforcement happens in:

- **Route protection** (`ProtectedRoute.tsx`): `/settings` blocked for non-admin roles
- **Navigation filtering** (`AuthenticatedShell.tsx`): Settings link hidden for non-admin
- **UI action visibility** (`Recipes.tsx`, `RecipeDetail.tsx`, `Documents.tsx`, `Movements.tsx`, `Labels.tsx`): Create/Edit/Delete/Void buttons hidden based on `canCreate`/`canEdit`/`canDelete`. `InventoryTable.tsx` is read-only for every role since PR-6 (no lot actions)
- **Runtime guards**: All handler functions check capabilities before executing mutations (e.g., `handleUploadDocument`); the backend enforces the same capabilities on every endpoint

**Key enforcement points**:
- Inventory (`/inventory`): read-only for every role (`GET /inventory` requires `canRead`); no `+ Lotto`, `Modifica`, `Elimina` since PR-6
- Catalog (`/catalog`, D68): read for every role; "Nuovo prodotto"/"Nuovo fornitore" `canCreate`, corrections of products, suppliers and lots `canEdit`; no deletion. The unit of a product with lots or movements never changes (backend 409 `product_unit_locked`)
- Documents "Carica documento" (upload → OCR → review → crea lotti, `DocumentReviewPanel`): `canCreate` required (invisible for lettura)
- Recipes create button: `canCreate` required
- Recipe preparation form: `canCreate` required
- Traceability (`/traceability`, D69): read for every role; "Correggi lotti" of a preparation `canEdit`, never on voided or imported ones
- Allergens window (`ProductLabelModal`): save and confirm need `canEdit` (operatore, admin); lettura gets 403
- Documents: delete a document in `ocr_error` (panel "Elimina documento" and history "Elimina"): `canCreate`; any other document only `canDelete` (backend `DELETE /documents/{id}`, D42), and nobody deletes one from which goods were loaded (409, D67)
- Movements "Annulla movimento" and Labels "Annulla preparazione" (`VoidDialog`, reason required): `canDelete`. Lots and suppliers with movements are never deleted (409, D67)
- Documents review "Crea lotti" (`DocumentReviewPanel`): `canCreate` required; OCR result and review endpoints require `canCreate` on the backend (decision Q14)

## Critical Invariants

1. **PostgreSQL (backend FastAPI) is the only source of truth** for the MVP (audit decision Q2, 2026-12-05). IndexedDB/Dexie is a read-only cache for backend entities, kept in the `cache_*` tables: backend repositories write only there, never with `clear()`, and never touch the legacy local tables (`suppliers`, `products`, `lots`, `movements`, `documents`), which feed the migration page and the backup (PR-5, `docs/decisions/006-dexie-backend-cache.md`). Since PR-6 the Inventory page reads the backend only (`GET /inventory`, read-only); Since PR-12b Recipes, RecipeDetail and Labels read and write only through the backend (`/api/v1/recipes`, `/api/v1/preparations`, `src/repositories/recipeBackendRepository.ts`, design `docs/design/recipes-labels-backend.md`); the local recipe and inventory tables are read-only legacy data, imported once per device from the Migration page (PR-12c, `POST /api/v1/recipes/import`, idempotent); no new Dexie cache and no offline reprint. The old invariant "All data lives in IndexedDB" is obsolete.
2. `LabelPreviewModal` is the **single source of truth** for label preview/print - uses `print-none` and `print-label` CSS classes. The `.print-label` block is a portal on `<body>` (outside `#root`), hidden on screen; in print only it is shown, in normal flow (`PRINT_LABEL_CSS`, D40): never `visibility: hidden` on the page or `position: fixed` on the label, which printed one copy per page. Label content (D44): preview and print show the same Italian text, "Può contenere" is printed whenever the snapshot has traces, the operator is never printed, a preparation needs the allergens of every ingredient confirmed (`allergens_verified_at`, migration 014, D49: set only by `POST /products/{id}/allergens/confirm`, reset by any change to allergens or traces; never fill it in a migration, import or seed), allergen names come only from `src/domain/allergens.ts`, ingredients are ordered by weight on the server (`docs/decisions/003-label-preview-flow.md`)
3. Service worker registration is **inline in index.html** (not auto-injected) - detects `/lab-inventory-app/` path at runtime
4. Manifest uses **relative paths** (`.`) for GitHub Pages compatibility
5. Build with `GITHUB_PAGES=true` for correct base paths
6. Recipe preparations auto-print on Labels page via `window.print()` after 500ms when `?prep=` URL param present, once per preparation; closing the preview removes `?prep=` (replace) so it never reopens (D39). With a new app version waiting nothing prints until "Aggiorna ora" (D62): print only through `printIfCurrent` (`src/util/appUpdate.ts`). A voided preparation is not printed by the app (D67): no auto-print, button disabled, screen-only warning. Another device may have voided it: every preview opened from a list goes through `useLabelPreview`, which reads the preparation again before printing and does not print without an answer from the server
7. Demo seed data (`src/seeds/seedData.ts`, `seedDemoInventory`) is written **only in development builds**; production builds never seed and Dexie has no `users` table (audit D29).
8. **Vincoli DB (PR-9, migrazione 012)**: lotti univoci per `(product_id, lot_number)`, SKU univoco se valorizzato, quantità `numeric(14,3)` esposte come numeri JSON, `Lot.quantity` bloccata dopo il primo movimento non annullato. Un lotto creato da un documento ha una scadenza o la scelta esplicita `lots.no_expiry` (migrazione 015, D66): mai dedurla per i lotti esistenti, in migrazioni, import o seed. Lotti e movimenti sono sempre nell'unità del prodotto (`products.default_unit`): una quantità scritta in un'altra unità passa da `backend/app/units.py` (stesse regole in `src/util/units.ts`), che converte solo kg/g e l/ml e altrimenti rifiuta (D47). Chi registra un movimento invia l'unità vista a schermo (`unit`, D70): se è cambiata si rifiuta (409 `product_unit_changed`), mai convertire in silenzio. I modelli ORM devono coincidere con lo schema Alembic (`alembic check` nel job CI `migrations`): ogni modifica allo schema passa da una nuova revisione Alembic con i modelli allineati.
9. **Dipendenze del backend (PR-11)**: Python 3.12 in immagine e CI; ogni versione è fissata in `backend/requirements.lock` (`scripts/backend-lock.sh`) e controllata da `scripts/backend-audit.sh` (job CI `deps-audit`, eccezioni motivate in `backend/audit-ignore.txt`). Nessuna dipendenza nuova senza approvazione dell'utente. Il codice del backend resta compatibile anche con Python 3.9 e le vecchie versioni di `backend/.venv` finché la demo non viene aggiornata.
10. **Movimenti (D67)**: un movimento non si elimina né si riscrive (cambia solo la nota), si annulla con autore e motivo (`POST /movements/{id}/void`); ogni query di giacenza esclude gli annullati (`Movement.voided_at.is_(None)`).
11. **Lotti delle preparazioni (D69)**: i lotti degli ingredienti si registrano in `preparation_lots` (migrazione 017) e non si consumano: nessun movimento, nessuna giacenza cambia. Mai dedotti né preselezionati, nemmeno in migrazioni o import: senza riga il lotto è "non indicato". Si correggono solo segnando la riga come tolta e aggiungendone un'altra. Non fanno parte dello snapshot né dell'etichetta stampata.

**Cache note**: After broken deployments, users may need hard refresh or clear site data to remove stale service workers.

## Sensitive Components

- **Do not** modify `vite.config.mts` PWA settings without testing installability; `navigateFallbackDenylist` must keep `/api/`, `/health` and `/ready` out of the `index.html` fallback (D41, checked by `npm run verify:pwa`); never open an API URL with a navigation (`window.open`, `<a href>`): use `fetch` + Bearer and `openBlobInNewTab` (`src/util/openBlob.ts`)
- **Do not** change `LabelPreviewModal` without checking print output (both modal preview and print-only `.print-label` div)
- **Do not** alter `public/404.html` without testing deep-link refresh
- `src/repositories/db.ts` schemas are live - changes require migration logic

## Verify Before Completion

- `npm run quality` passes (typecheck + vitest + build + verify:pwa)
- For changes touching backend, E2E stack or flows: `npm run e2e:verify` exits 0 (report the summary table)
- Types: `npx tsc --noEmit` (no errors)
- Build: `npm run build` (no errors)
- PWA: `npm run verify:pwa` (all checks pass)
- Manual smoke test for the changed feature

## Report Work

Follow the pattern:
1. What was incomplete/corrected
2. Exact files changed
3. Fixes applied
4. Build/TypeScript/test results
5. Confirmation of feature stability

## Change Protocol

When a task changes behavior, architecture, commands, or constraints, update the relevant documentation in the same task.

Use this rule:

- Update `README.md` if setup, scripts, feature overview, or developer-facing usage changed
- Update `docs/architecture.md` if flows, component responsibilities, data model, or table coverage changed
- Update `docs/pwa-and-deploy.md` if manifest, service worker, routing, GitHub Pages, build/deploy, or base path behavior changed
- Update `docs/data-safety.md` if backup/export/restore scope, validation, overwrite behavior, or limitations changed
- Update `docs/runbook.md` if operational commands, smoke checks, or troubleshooting steps changed
- Update `docs/decisions/*.md` if a structural decision changed or a new long-lived technical decision was introduced
- Update `AGENTS.md` if invariants, sensitive components, verification rules, or AI workflow expectations changed

Do not duplicate documentation across files. Prefer updating the canonical document and linking to it from other docs.

If a change affects a sensitive area, check docs before editing code and update docs before claiming completion.

Sensitive areas include:
- `src/repositories/db.ts`
- `src/repositories/backupRepository.ts`
- `vite.config.mts` (base path/PWA settings)
- `index.html` (service worker registration)
- `public/404.html` (SPA fallback)
- `src/main.tsx` (router basename via import.meta.env.BASE_URL)
- `src/components/ui/LabelPreviewModal.tsx`
- `src/components/ui/Modal.tsx`
- `src/components/ui/AuthenticatedShell.tsx`
- LAN CLI `./inventory`: a thin wrapper over the `scripts/lan-*` scripts (never duplicate their logic; every command runs with `umask 022`). `./inventory update` and `./inventory install` follow the same rules as `lan-update.sh`/`lan-install.sh` (never from this repository); `start`, `stop`, `restore --replace-live` on a real installation only on explicit user request; `status` and `doctor` are read-only. Prove with `scripts/lib/inventoryCli.test.mjs` (`npm run test:scripts`), update `docs/release/lan-install.md` §0
- LAN release packaging: `deploy/lan/` (Compose, Dockerfile, nginx) and `scripts/lan-install.sh`, `scripts/lan-compose.sh` (prove with the test project and `scripts/lan-smoke.mjs`, update `docs/release/lan-install.md`)
- LAN update and rollback: `scripts/lan-update.sh`, `scripts/lan-rollback.sh`, `scripts/lan-status.sh`, `scripts/lib/lan-release-lib.sh` (never switch before backup, `check-data` and a successful migration; prove with `npm run test:scripts` and `npm run lan:update-drill`, update `docs/release/lan-install.md` §9)
- LAN backup and restore: `scripts/lan-backup.sh`, `scripts/lan-restore.sh`, `scripts/lan-backup-macos.sh`, `scripts/lan-backup-watch.sh`, `scripts/lib/lan-backup-lib.sh` (the launchd agent is installed only by the user: agents run `backup-schedule plan` and tests with a fake `launchctl`, never `install` on this machine or on the pilot; retention and restore must only ever touch `backup-*` folders inside a folder with the `.lan-backups` marker; prove with `npm run test:scripts` and `npm run lan:backup-drill`, update `docs/release/lan-install.md` §8)
- OCR document flow: `src/components/ui/DocumentReviewPanel.tsx`, `src/hooks/useBackendDocumentReview.ts`, `src/repositories/documentOcrRepository.ts` and the backend proxy `backend/app/api/v1/documents.py` (OCR runs only in the external `invapp-ocr-service`; the in-browser Tesseract pipeline was removed, audit D07 — `src/api/legacyOcrGuard.test.ts` and CI block its return). Photos are reduced (longest side 4000 px) and EXIF-oriented in the browser before upload (`src/util/imageResize.ts`, D42); OCR errors keep distinct statuses and messages (422 file, 502 OCR failed, 503 unreachable, 504 timeout; `src/util/ocrErrors.ts`). Fixes inside the OCR repository are only described (`docs/design/ocr-service-fixes.md`), never applied from here

Every completion report must include:
1. Docs impacted: yes/no
2. Exact doc files updated
3. Invariants changed: yes/no
4. Any new limitation or operator-facing behavior introduced