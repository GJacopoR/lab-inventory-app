# PWA & Deployment

## PWA Configuration

- **vite-plugin-pwa** generates `sw.js`, `workbox-*.js`, `manifest.webmanifest`
- **Manifest**: `start_url: '.'`, `scope: '.'` (relative for base path support)
- **Icons**: `pwa-192x192.png` and `pwa-512x512.png` in `/public/`
- **Service worker registration**: Custom inline script in `index.html:12-23`, detects GitHub Pages path at runtime

## Build Output

After `npm run build` or `npm run build:pages`:
- `/dist/index.html` - Main entry (includes inline SW registration)
- `/dist/manifest.webmanifest` - PWA manifest
- `/dist/sw.js` - Workbox service worker with NavigationRoute for SPA fallback
- `/dist/workbox-*.js` - Workbox runtime
- `/dist/pwa-*.png` - Icons
- `/dist/404.html` - GitHub Pages SPA fallback

## GitHub Pages Strategy

- **Base path**: `/lab-inventory-app/` — the canonical command `npm run build:pages` sets `GITHUB_PAGES=true`, which makes Vite use this base path
- **404 fallback**: `public/404.html` saves `sessionStorage.redirect` then redirects to `/lab-inventory-app/`
- **SPA routing**: React Router uses `import.meta.env.BASE_URL` for dynamic basename; NavigationRoute in sw.js serves `index.html` for navigation requests

## Deployment

**Canonical deployment sequence:**
```bash
npm run quality
npm run deploy
```

`npm run deploy` automatically invokes:
1. `predeploy` → `npm run build:pages`
2. `build:pages` → `GITHUB_PAGES=true npm run build` (sets base path to `/lab-inventory-app/`)
3. `gh-pages -d dist` (publishes `dist/` to `gh-pages` branch)

**Individual commands:**
```bash
npm run build        # Local build (base path: /)
npm run build:pages  # GitHub Pages build (base path: /lab-inventory-app/)
npm run deploy       # Deploys dist/ to gh-pages branch (runs predeploy automatically)
```

Requires GitHub Pages live at `https://gjacopor.github.io/lab-inventory-app/`.

## Service Worker & Cache Troubleshooting

- **Service worker registration** is a custom inline script in `index.html` (not auto-injected). It detects the GitHub Pages path at runtime:
  - Local: registers `/sw.js` with scope `/`
  - GitHub Pages: registers `/lab-inventory-app/sw.js` with scope `/lab-inventory-app/`

- **Stale cache / old service worker symptoms**:
  - App loads but shows old version after deploy
  - 404 on refresh for deep links
  - Offline indicator incorrect
  - "Update available" prompt not appearing

- **Recovery steps**:
  1. Hard refresh: `Cmd+Shift+R` (Mac) / `Ctrl+Shift+R` (Windows/Linux)
  2. If persistent: DevTools → Application → Service Workers → "Unregister" → reload
  3. If still stuck: DevTools → Application → Clear storage → "Clear site data" → reload
  4. Verify `navigator.serviceWorker.controller` matches the new `sw.js` in DevTools Network tab

- **Root cause**: A former deployment used an incorrect `/inventory-app/` base path; those cached paths may persist in users' browsers. The current configuration uses the canonical `/lab-inventory-app/` path and the SW scope detection at runtime handles it correctly, but stale registrations from the old path can survive deployments.

## Known Constraints

- Service worker scope determined at runtime (detects `/lab-inventory-app/` path)
- Offline limited to app shell + cached assets (no server sync)
- Update prompt requires user click (registerType: 'prompt')