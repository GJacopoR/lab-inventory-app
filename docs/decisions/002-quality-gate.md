# Decision: Lightweight Quality Gate

## Context

Full E2E testing adds maintenance overhead for a small team.

## Decision

Use static verification (`scripts/verify-pwa.js`) + unit tests (Vitest) + TypeScript check.

## Consequences

- Fast feedback during development
- Minimal maintenance burden
- Some manual verification still required (see MANUAL_CHECKLIST.md)

## Status update (2026-12-05)

- `npm run quality` now runs `build` before `verify:pwa`, so the PWA check never validates a stale `dist/`.
- A minimal CI (`.github/workflows/ci.yml`) runs the same frontend gate on every PR and push to `dev`/`main`.
- The isolated E2E suite runs with `playwright.e2e.config.ts` (`npm run e2e:test`); a backend CI job is planned after the test DB is isolated (audit A04).

