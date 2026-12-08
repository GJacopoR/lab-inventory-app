# PWA & Deployment

## PWA Configuration

- **vite-plugin-pwa** generates `sw.js`, `workbox-*.js`, `manifest.webmanifest`
- **Manifest**: `start_url: '.'`, `scope: '.'` (relative for base path support)
- **Icons**: `pwa-192x192.png` and `pwa-512x512.png` in `/public/`
- **Service worker registration**: Custom inline script in `index.html:12-23`, detects GitHub Pages path at runtime

## Build Output

After `npm run build`:
- `/dist/index.html` - Main entry (includes inline SW registration)
- `/dist/manifest.webmanifest` - PWA manifest
- `/dist/sw.js` - Workbox service worker with NavigationRoute for SPA fallback
- `/dist/workbox-*.js` - Workbox runtime
- `/dist/pwa-*.png` - Icons
- `/dist/404.html` - GitHub Pages SPA fallback

## GitHub Pages Strategy

> **Disattivato** (2026-12-05, audit Q9). Il deploy automatico su push a `main` è stato rimosso: `.github/workflows/deploy.yml` gira solo con `workflow_dispatch`. L'app richiede il backend FastAPI; il rilascio previsto è in LAN tramite nginx (`docs/runbook-m1b.md`). Le note seguenti restano per lo storico.

- **Base path**: `/lab-inventory-app/` (set via `GITHUB_PAGES=true` env var before `npm run build`)
- **404 fallback**: `public/404.html` saves `sessionStorage.redirect` then redirects to `/lab-inventory-app/`
- **SPA routing**: React Router uses `import.meta.env.BASE_URL` for dynamic basename; NavigationRoute in sw.js serves `index.html` for navigation requests

## Deployment

```bash
# From project root
GITHUB_PAGES=true npm run build  # Build with correct base paths
npm run deploy                   # Deploys /dist to gh-pages branch
```

Requires GitHub Pages live at `https://gjacopor.github.io/lab-inventory-app/`.

## API base URL in builds

`VITE_API_BASE` must include the API version prefix. When it is unset, the build uses `/api/v1` (same origin), which matches the nginx `location /api/` proxy in `nginx/inventory.conf` (document uploads up to 50 MB and `/ready` are routed too since PR-10a; LAN release plan: `docs/release/lan-release-design.md`). Before PR-3 the default was `/api`, so a production build without the variable called `/api/auth/login`, which does not exist on the backend. See `docs/architecture.md` → "API client and base URL".

The LAN release (PR-10b, `docs/release/lan-install.md`) builds the frontend inside the `web` image (`deploy/lan/web.Dockerfile`) with base path `/` and no `VITE_API_BASE`, so the app calls `/api/v1` on the same origin; nginx in that image (`deploy/lan/nginx/inventory.conf.template`) keeps the same cache rules as `nginx/inventory.conf` (`index.html`, `sw.js` and `manifest.webmanifest` never cached, hashed assets cached for a year). The service worker registers only over HTTPS with a trusted certificate: with the self-signed test certificate the app works but is not installable.

## Known Constraints

- Service worker scope determined at runtime (detects `/lab-inventory-app/` path)
- Offline limited to app shell + cached assets (no server sync)
- Update prompt requires user click (registerType: 'prompt')
- **Cache note**: If old `/inventory-app/` paths cached, hard refresh or clear site data required