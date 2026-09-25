# Decision: Centralized Data Backend for Multi-Device Sync (BFF Architecture)

## Context

- The app is currently local-first: all operational data (inventory, lots, movements, recipes, preparations, documents, users) lives in per-device IndexedDB via Dexie, with no sync between devices and manual JSON export/import as the only backup mechanism.
- A company-owned machine will also host a new OCR backend service (see ADR 006), running FastAPI + PaddleOCR in Docker.
- The team wants multiple mobile/desktop devices to share the same live data instead of each device having its own isolated copy.
- The company machine is CPU-only capable (confirmed: no usable GPU for this purpose either candidate machine has), 8GB RAM, and will run Docker.

## Decision

- Introduce a second, independent backend service ("invapp-data-service"), separate from the OCR service, running on the same company machine but as its own container with its own resource limits.
- This service exposes a REST API (FastAPI) backed by SQLite in WAL mode as the initial database choice (not Postgres, to keep operational overhead minimal for a small team).
- Authentication moves from local bcrypt-in-IndexedDB to JWT-based auth issued by this backend service.
- The frontend (inventory-app) becomes a BFF-style consumer: it calls invapp-data-service for inventory/recipes/labels/documents data, and invapp-ocr-service for OCR extraction, instead of owning the data locally.
- Dexie/IndexedDB is not removed. It is repurposed as an offline-first local cache: reads can be served from local cache when the network/service is unreachable; writes made offline are queued and synced when connectivity returns.
- The two backend services (data and OCR) remain architecturally independent: separate containers, separate resource limits, separate failure domains. A crash or overload in the OCR service must not affect data service availability, and vice versa.

## Consequences

- This is a major architectural shift from local-first to network-dependent for core application data, not just OCR.
- Existing repositories (inventoryRepository, recipeRepository, documentRepository, backupRepository) require significant rework to call the new API instead of Dexie directly, with Dexie demoted to a cache/sync layer.
- Existing local user data (bcrypt-hashed users, inventory, recipes already stored per-device) needs a migration/import strategy into the new centralized database; this must be addressed in a dedicated migration plan before rollout.
- Backup/restore semantics change: the source of truth moves from per-device export/import to the centralized database; a new server-side backup strategy is needed (e.g., scheduled SQLite file backup).
- New sensitive areas introduced: data service API contract, JWT auth/session handling, sync/conflict resolution logic for offline writes, and network configuration shared with the OCR service on the same machine.
- Offline behavior must be explicitly redefined: what works with no network, what is read-only, what queues for later sync.
- This ADR does not yet decide the full sync/conflict-resolution strategy or the user migration plan — those require follow-up ADRs/implementation notes before coding begins.

## Status

Proposed