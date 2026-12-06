# Data Safety

## Backup Contents

The export includes 10 local entity tables (see Architecture for full table list). See `src/repositories/backupRepository.ts` for the exact list.

- **Note**: Legacy tables `lots` and `movements` are **not** included in backup
- **Not exported**: the `cache_*` tables (read-only copy of backend data, rebuilt from the backend) and user accounts (the local `users` table with demo password hashes was removed in Dexie v2, audit D29; users live only in PostgreSQL)
- Only `inventoryItems`, `inventoryLots`, `inventoryMovements` are backed up for inventory
- All recipe tables are backed up

Metadata: `version` ('1.0'), `exportedAt` (ISO timestamp).

## Restore Behavior

- **Destructive**: Restore completely replaces current data (all 10 tables cleared; `cache_*` tables untouched)
- Confirmation dialog required on Settings page before import
- Validation: rejects invalid files with "File di backup non valido o corrotto"
- Transaction ensures atomicity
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
- Backend data (PostgreSQL) is not part of this backup: it is covered by the server backup (`docs/runbook-m1b.md`)

## Recovery Strategy

1. Export regularly: Settings → Export
2. Store backup files securely
3. Restore via Settings → Ripristina dati
4. Verify Dashboard and Recipes load after restore