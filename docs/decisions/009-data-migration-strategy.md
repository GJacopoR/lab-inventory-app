# Decision: Migration Strategy from Per-Device Local Data to Centralized Backend

## Context

- ADR 007 introduces invapp-data-service as the new source of truth for inventory, recipes, labels, documents, and users, replacing per-device Dexie/IndexedDB as the system of record.
- ADR 008 defines the sync/conflict model for ongoing multi-device operation once the centralized backend is live.
- Neither ADR addresses the one-time problem: existing devices already have real operational data in their local IndexedDB (users with bcrypt password hashes, inventory items/lots/movements, recipes/preparations, saved documents) that must not be silently lost when this migration happens.
- There is currently no server-side database yet; this migration only needs to happen once, from an unknown number of existing devices, at rollout time.

## Decision

- Migration is a one-time, explicitly triggered, admin-supervised operation — not automatic or silent.
- Use the existing backup/export feature (docs/data-safety.md, backupRepository.ts) as the migration vehicle: an admin exports the current per-device JSON backup from each device that holds meaningful data, then imports it into the new invapp-data-service via a dedicated one-time import endpoint/script.
- Before rollout, designate exactly one device's data as the "primary" dataset to seed the centralized database (the device with the most complete/current inventory and recipe data), to avoid needing automatic multi-source merge logic for the initial migration.
- Data from any other devices with divergent local state must be reviewed manually before import; this ADR does not attempt automatic merge of multiple divergent local datasets at migration time.
- User accounts require special handling: existing bcrypt password hashes can be imported as-is if the new backend also uses bcrypt verification, avoiding forced password resets; if the new backend uses a different hashing scheme, all users must reset passwords post-migration.
- Legacy tables already excluded from backup (lots, movements per docs/data-safety.md) are not migrated; they remain deprecated and are not carried into the centralized schema.
- After successful migration and verification, affected devices switch their frontend build/config to point at invapp-data-service; local Dexie data on those devices is not deleted automatically, but is superseded and should be treated as a fallback only during a defined transition window.
- Document binaries (currently base64 in IndexedDB, not included in JSON backups per existing data-safety documentation) require a separate migration path if they must be preserved centrally; this ADR flags this as an open gap rather than solving it, since the export/import mechanism as it exists today does not carry them.

## Consequences

- Migration requires a documented, manual runbook procedure (to be added to docs/runbook.md later, not in this ADR) rather than a one-click automated tool for the first rollout.
- Choosing one "primary" device dataset means any real data entered on other devices before migration must be manually reconciled or re-entered; this is an accepted limitation for a small-team rollout, not a general-purpose data merge solution.
- The document-binaries gap must be resolved (either by extending backup/export to include them, or by a separate file migration step) before documents created pre-migration can be considered fully preserved.
- This is a one-time transitional process; ongoing sync after migration is governed by ADR 008, not by this ADR.
- Rollback plan: until the transition window closes, devices could theoretically revert to local Dexie data if the centralized backend proves unstable; this must be considered when deciding how long to keep local data intact post-migration.

## Status

Proposed