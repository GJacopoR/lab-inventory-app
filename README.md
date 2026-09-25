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

## Quality Gate

```bash
npm run typecheck    # TypeScript check
npm run test         # Unit tests (Vitest)
npm run verify:pwa   # Static PWA verification
npm run quality      # Run all: typecheck + test + verify:pwa
```

## Build & Deploy

```bash
npm run build        # Local build (base path: /)
npm run build:pages  # GitHub Pages build (base path: /lab-inventory-app/)
npm run deploy       # Deploy to GitHub Pages — runs predeploy → build:pages → gh-pages -d dist
```

**Canonical deployment sequence:**
```bash
npm run quality
npm run deploy
```

`npm run deploy` automatically invokes:
1. `predeploy` → `npm run build:pages`
2. `build:pages` → `GITHUB_PAGES=true npm run build` (sets base path to `/lab-inventory-app/`)
3. `gh-pages -d dist` (publishes `dist/` to `gh-pages` branch)

## Features

- **Inventory tracking** with lot management and expiry dates
- **Recipe management** with ingredient lists and preparations
- **Label printing** with preparation-based workflow
- **Offline support** via service worker
- **Data backup/restore** for safety

See `docs/` for detailed documentation.