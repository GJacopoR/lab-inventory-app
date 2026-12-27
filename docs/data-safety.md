# Data Safety

The backup of the app is the **server backup** (`./inventory backup`, section "Server Backup" below).
Settings → "Vecchi dati di questo browser" exports and restores only what the first versions left in
IndexedDB on that device. It never reads or writes the server. The Migration page copies to the server
the suppliers, products, recipes and preparations found there; legacy stock items, lots, movements and
documents are not copied and stay only in the browser and in the exported file. The Settings page
shows the number of rows in each table, zero included (`countBackupData`, D56).

## Browser Export Contents

The export includes 10 local entity tables (see Architecture for full table list). See `src/repositories/backupRepository.ts` for the exact list.

- **Note**: Legacy tables `lots` and `movements` are **not** included in backup
- **Not exported**: the `cache_*` tables (read-only copy of backend data, rebuilt from the backend) and user accounts (the local `users` table with demo password hashes was removed in Dexie v2, audit D29; users live only in PostgreSQL)
- Only `inventoryItems`, `inventoryLots`, `inventoryMovements` are backed up for inventory
- All recipe tables are backed up

Metadata: `version` ('1.0'), `exportedAt` (ISO timestamp).

## Restore Behavior

- **Destructive**: Restore completely replaces the legacy data of this browser (all 10 tables cleared; `cache_*` tables and server data untouched)
- Confirmation dialog required on Settings page before import
- Validation: rejects invalid files with "File di backup non valido o corrotto"
- Clearing and loading are two separate transactions: if the file passes the validation but a row cannot be added (e.g. duplicate id), nothing is loaded and the legacy tables stay empty
- Page auto-refreshes on success

## Validation Rules

1. Must be an object (not null, string, array)
2. `version === '1.0'`
3. `exportedAt` is a valid string
4. All 10 entity keys exist as arrays
5. `users` (backups exported before Dexie v2) is optional; if present it must be an array and it is ignored on restore

## Limitations

- No incremental backup (full export only)
- No encryption (plain text JSON)
- No auto-backup (manual trigger)
- Document binaries not included
- Device-local data (no sync)
- Legacy `lots`/`movements` tables not backed up
- Since PR-12b/PR-12c recipes and preparations live in PostgreSQL (server backup); the local recipe tables in this JSON backup are legacy data, imported into the backend from the Migration page
- Backend data (PostgreSQL) and uploaded documents are not part of this backup: they are covered by the server backup (LAN release: `scripts/lan-backup.sh`, see below)

## Server Backup (LAN release, PR-10c)

The source of truth (PostgreSQL) and the uploaded documents are backed up on the server by
`scripts/lan-backup.sh`: nightly `pg_dump -Fc` plus an archive of the uploads, with manifest and
checksums, retention 14 daily + 8 weekly, optional copy to a mounted off-site folder, and
`scripts/lan-restore.sh` (non-destructive check, restore into a new database, or replacement of
the live one after an automatic safety backup). Server backups contain personal data and the
users' password hashes and are **not encrypted**: keep the backup folders restricted (700/600) on
the server and on the off-site destination. Full procedure, RPO/RTO and the monthly restore
check: [`docs/release/lan-install.md`](release/lan-install.md) §8.

## Recovery Strategy

1. Server data: scheduled backup plus `./inventory backup`, copy off the server, monthly restore check ([`docs/release/lan-install.md`](release/lan-install.md) §8)
2. Legacy data of a browser, only if its counts in Settings are not all zero: run the Migration page; before clearing the browser or changing device, Settings → "Esporta i vecchi dati"
3. Restore of that file: Settings → "Ripristina i vecchi dati", on any device; then run the Migration page there