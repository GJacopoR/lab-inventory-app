# Decision: Offline Sync and Conflict Resolution Strategy for Centralized Data Backend

## Context

- ADR 007 introduced a centralized data backend (invapp-data-service) as the new source of truth, with Dexie/IndexedDB demoted to an offline-first local cache.
- Multiple devices (mobile/desktop) will read and write the same entities (inventory items, lots, movements, recipes, preparations, documents) against this shared backend.
- The app must remain usable when the device is offline or the backend is unreachable, per the existing PWA/offline expectations already documented for this project.
- Without an explicit strategy, concurrent edits from different devices (e.g., two operators adjusting the same lot's quantity while offline) can silently overwrite each other or corrupt data.

## Decision

- Define three data categories with different sync behavior:
  1. Append-only/audit data (e.g., inventoryMovements, recipePreparations once created): safe to sync additively, no conflict resolution needed since these are never edited after creation.
  2. Mutable low-contention data (e.g., inventoryItems, recipes master data): last-write-wins based on a server-assigned updatedAt timestamp, since edits to the same item by different users at the same time are rare and low-risk.
  3. Mutable high-contention data (e.g., inventoryLots.quantity, stock levels): must not use naive last-write-wins. Use an explicit quantity delta/movement-based model instead of overwriting absolute quantity — i.e., clients sync "add movement of -2kg" rather than "set quantity to X", so concurrent offline changes compose correctly rather than overwrite.
- Each entity record includes a server-assigned monotonic version or updatedAt timestamp; the client must send the last-known version with updates so the server can detect staleness.
- When the server detects a conflict it cannot auto-resolve (e.g., conflicting edits to the same recipe's ingredient list), the API returns a conflict response (e.g., HTTP 409) with both versions; the frontend must surface this to the user for manual resolution rather than silently picking one side. Define this as a required UX behavior, not yet the detailed UI.
- Offline writes are queued locally (in IndexedDB) with a pending-sync flag and retried when connectivity returns; queued writes are applied in the order they were created on that device.
- Document status/document OCR results are treated as create-only from the client's perspective once saved (no concurrent-edit conflict scenario expected), simplifying that entity's sync behavior.

## Consequences

- The frontend needs a sync engine/queue, not just simple API calls: pending writes must be tracked, retried, and reconciled with server responses.
- The backend must implement versioning/timestamps on every syncable entity and a conflict-detection path, not just plain CRUD.
- Inventory quantity changes must be modeled as movements/deltas end-to-end (this aligns with the existing inventoryMovements concept already in the domain model), not as direct quantity overwrites, to avoid silent data loss.
- A conflict-resolution UI/UX will be required for the rare high-contention cases; this ADR does not design that UI, only mandates that silent overwrite is unacceptable.
- This increases implementation complexity significantly compared to a naive "just call the API" approach, but is necessary given multi-device usage with intermittent connectivity.
- Testing must include multi-device/offline simulation scenarios before this ships, not just single-device happy-path testing.

## Status

Proposed