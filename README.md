# Lab Inventory PWA

A local-first Progressive Web App for kitchen/lab inventory and recipe management.

## Tech Stack

- **React 18** + **TypeScript** + **Vite**
- **Dexie.js** (IndexedDB wrapper) for local data
- **Tailwind CSS** for styling
- **React Router v6** for navigation
- **vite-plugin-pwa** for service worker and manifest

## Development

```bash
npm install          # Install dependencies
npm run dev          # Start dev server at http://localhost:5173
```

## E2E Test Commands

| Command | Description |
|---------|-------------|
| `npm run test:e2e:ocr` | Serial journey (mocked OCR) — **default** |
| `npm run test:e2e:ocr:journey` | Explicit serial workflow |
| `npm run test:e2e:ocr:isolated` | Parallel isolated tests (mocked OCR) |
| `npm run test:e2e:ocr:all` | Both suites |

**Important**: All E2E tests mock `POST /ocr/extract`. They:
- Do NOT start PaddleOCR/Docker
- Do NOT verify real OCR accuracy
- Do NOT write persistent data
- Real backend verification is a separate concern (not in this repo)

## Quality Gate

```bash
npm run typecheck        # TypeScript check
npm run test             # Unit tests (Vitest)
npm run test:e2e:ocr     # E2E tests for Documents/OCR workflow (Playwright)
npm run verify:pwa       # Static PWA verification
npm run quality          # Run all: typecheck + test + verify:pwa
```

## Build & Deploy

```bash
npm run build      # Build to /dist
GITHUB_PAGES=true npm run build  # Build with /lab-inventory-app/ base path
npm run deploy     # Deploy to GitHub Pages (gh-pages branch)
```

## Features

- **Inventory tracking** with lot management and expiry dates
- **Recipe management** with ingredient lists and preparations
- **Label printing** with preparation-based workflow
- **Offline support** via service worker
- **Data backup/restore** for safety

See `docs/` for detailed documentation.