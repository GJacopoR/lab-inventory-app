# Decision: OCR Processing Delegated to a Company-Hosted Backend Service

## Context

- The current OCR pipeline runs entirely client-side in the browser using Tesseract.js (`src/util/ocr.ts`).
- This limits accuracy, cannot leverage more capable OCR engines, and ties OCR performance to the end user's device.
- A company-owned machine is available as a dedicated OCR backend:
  - CPU: Intel Core i5-10400 @ 2.90GHz
  - RAM: 8 GB
  - GPU: none (128 MB integrated graphics only, not usable for ML inference)
  - Storage: 238 GB
- This machine will run a self-hosted OCR service (engine to be finalized in a follow-up ADR or implementation note), reachable over the local network or VPN from the PWA.

## Decision

- OCR processing will be delegated to an HTTP API hosted on the company machine.
- The frontend (`Documents.tsx`) will send the uploaded file to this API instead of running Tesseract.js locally.
- The local-first architecture principle for *application data* (Dexie/IndexedDB) is unchanged. This decision introduces a deliberate, explicit exception: OCR *processing* now depends on network reachability to the company machine.
- The PWA remains local-first for everything else: inventory, recipes, labels, backup/restore.

## Consequences

- OCR now requires network connectivity to the company machine; document upload/processing will not work fully offline.
- A clear fallback/error UX is required when the OCR service is unreachable (see follow-up ADR/milestone).
- New sensitive area introduced: the OCR API contract and network configuration.
- Existing `src/util/ocr.ts` parsing logic (layout detection, header extraction, validation) may be ported to the backend service rather than duplicated, to avoid maintaining two parsers.
- This is a deliberate architectural exception and must be documented, not treated as reintroducing a general backend dependency for the app.

## Status

Proposed