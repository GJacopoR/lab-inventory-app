# Developer Runbook

## Common Commands

See `README.md` for all commands. Quick reference:
- `npm run dev` - Development server
- `npm run quality` - Full verification (typecheck + test + build + verify:pwa)
- `npm run e2e:backend:test` - Backend pytest on the dedicated `inventory_test` database (see `docs/runbook-m1b.md` §9)
- `npm run e2e:db:check` - Read-only data check on `inventory_e2e` before applying migration 012 (see `docs/runbook-m1b.md` §7)

## Avvio rapido (LAN release)

On the LAN server everything goes through `./inventory` (details and checks:
[`docs/release/lan-install.md`](release/lan-install.md) §0):

- `./inventory start` - prerequisites, start, wait for `/ready`, print URL and version (idempotent)
- `./inventory status` - containers, health, version, URL, last backup (date and outcome), disk
- `./inventory doctor` - stable IP, ports, Docker memory, umask, disk, certificate, restart policy; exit 1 on problems
- `./inventory logs [service] [-n N] [-f]`, `./inventory backup`, `./inventory restore <backup|latest> <mode>`
- `./inventory backup-schedule [plan|install|status|remove]` - macOS only: hourly check that runs the missing daily backup and warns after `LAN_BACKUP_ALERT_HOURS` (default 36) without one; `plan` (default) changes nothing (`docs/release/lan-install.md` §8.4)
- `./inventory update <tag>` - then `./inventory restore latest --check` (the update backup replaces the same-day one, audit D35)
- `./inventory users [list|add|password|role|disable|enable] [user]` - accounts: who leaves the lab is excluded with `disable`, passwords are typed at the prompt (`docs/release/lan-install.md` §6, Utenti)
- `./inventory stop`

Smoke after an update on an installation with real data: `./inventory smoke --skip-upload`
(login, `/auth/me`, every list with and without trailing slash, logout; no test data written),
with `LAN_SMOKE_USER` and `LAN_SMOKE_PASSWORD` set in the shell, then a label preview from the UI.

## Release/Deploy Checklist

- [ ] `npm run quality` passes
- [ ] Backend upgrade with new Alembic revisions: backup, `python -m app.cli check-data`, then `alembic upgrade head` (`docs/runbook-m1b.md` §7)
- [ ] `npm run build` succeeds  
- [ ] Manual smoke test on deployed URL
- [ ] Verify PWA install prompt appears

## Manual Smoke Checks

1. Load `/lab-inventory-app/` - should show login
2. Login and navigate to Dashboard
3. Create a recipe, prepare it, print label
3b. Inventario → after creating lots from a document, search the product: it shows the stock from the backend and "Dettagli" lists the lot (read-only, no lot buttons)
4. Go offline - offline banner should appear below the header (on a phone the menu button stays usable)
5. Settings → "Esporta i vecchi dati" (legacy data of this browser, with row counts; downloads JSON file)
6. Settings → "Ripristina i vecchi dati" (shows confirmation)
7. Documents → Upload an invoice image — OCR parses items with correct quantity/unit/product
8. Documents → Verify tabular (column-based) DDT documents detect layout and extract rows correctly
9. Documents → Verify generic freeform documents fall back to `parseGeneric` and produce valid items
10. Documents → Verify missing documentNumber/documentDate/supplierName triggers `needsReview`
11. Documents → Verify mobile view shows stacked product cards for editing OCR items (not horizontal scroll)
12. Documents → Click on history card opens scanned document in new tab
13. Documents → Verify dark mode inputs show light text on dark backgrounds
14. Settings → Migrazione dati (solo admin): eseguire la migrazione, verificare il report con categorie created/alreadyPresent/conflict/error e i record demo ignorati. Una seconda esecuzione deve dare 0 creati. I dati locali IndexedDB non devono essere modificati, nemmeno dopo aver visitato Movimenti e Documenti (verifica automatica: spec E2E `dexie-cache`).
15. Migrazione → rieseguire: deve essere idempotente (tutti già presenti, nessun duplicato).

For exhaustive checks, see `MANUAL_CHECKLIST.md`.

## Troubleshooting

| Issue | Action |
|-------|--------|
| TypeScript errors | Run `npx tsc --noEmit`; check imports in `src/models.ts` and `src/domain/` types |
| PWA not installable | Run `npm run verify:pwa`; verify manifest.webmanifest in /dist; check DevTools > Application |
| GitHub Pages 404 on refresh | Verify `/dist/404.html` exists; test `sessionStorage.redirect` handling |
| Service worker not registered | Check browser DevTools > Application > Service Workers; verify `index.html` inline registration |
| Offline not working | Verify NavigationRoute in /dist/sw.js; check network tab for uncached requests |
| LAN release: `migrate` fails with `No config file 'alembic.ini' found` | Checkout made with a restrictive umask (`077`): run `scripts/lan-install.sh --check-permissions`, then `chmod -R go+rX <repository>` and re-run the installer. Clone and update with `umask 022` (`docs/release/lan-install.md` §2, §7) |
| A request failed with 500, or is slow | Take the `X-Request-ID` of the response (or `request_id` in a 500 body) and look for it in `./inventory logs backend` / `logs web` (E2E: `npm run e2e:logs -- backend`): one line per request with date, status, duration and user id, traceback included. Format and what is never logged: `docs/release/lan-install.md` §6. Before an update the logs are saved in `<state>/logs/` |

See `docs/pwa-and-deploy.md` for PWA configuration details.