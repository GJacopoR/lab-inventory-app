# Decision: Dexie as a read-only cache of backend entities (`cache_*` tables)

Date: 2026-12-06 · Audit: D05, D15, D29 · Roadmap: PR-5 (14E-b) · Partially supersedes `001-local-first-dexie.md`

## Context

PostgreSQL is the only source of truth for the MVP (audit decision Q2, Option B). The backend repositories cached their lists in the same Dexie tables that held the pre-backend local data (`suppliers`, `products`, `lots`, `movements`, `documents`) with `clear()` + `bulkAdd`. Visiting Movimenti or Documenti erased the local data that the migration page and the JSON backup read, and the cache held only the first page (50 rows) of each list. The demo seed (with demo password hashes in a local `users` table) ran in production too.

## Decision

- Dexie schema **version 2** adds five tables `cache_products`, `cache_suppliers`, `cache_lots`, `cache_movements`, `cache_documents`, keyed by the backend id and storing the backend list shape. Only the backend repositories write them, through `src/repositories/cacheSync.ts`.
- The cache is never cleared: rows are upserted. Only a full, unfiltered list (all pages) aligns the cache to the backend by deleting the ids the backend no longer has.
- The legacy tables become read-only local data for the migration page and the backup.
- Version 2 drops the `users` table; the demo seed runs only in development builds.

## Consequences

- Legacy local data survives any navigation; the migration is idempotent and skips the demo seed.
- Lists without `skip`/`limit` load every page (correct, but heavier than the old 50-row page on large datasets).
- Upgrading to v2 drops local `users` rows (demo hashes only). Legacy data already erased by earlier versions cannot be recovered.
- The `cache_*` tables are not part of the JSON backup: they are rebuilt from the backend.
