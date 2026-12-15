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
- `/dist/sw.js` - Workbox service worker with NavigationRoute for SPA fallback, never for `/api/`, `/health` and `/ready` (`navigateFallbackDenylist`, D41; checked by `npm run verify:pwa`)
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

## Navigazioni verso le API e file dei documenti (D41)

Il precache di Workbox registra un `NavigationRoute` che risponde con `index.html` a ogni
navigazione nello scope. Fino a D41 copriva anche `/api/...`: "Apri file" di un documento
(`window.open('/api/v1/documents/N/file')`) apriva l'app invece del file, su ogni dispositivo
con il service worker attivo (cioè con certificato attendibile, come il pilota con la CA
installata). Ora:

- `navigateFallbackDenylist: [/\/api\//, /\/health$/, /\/ready$/]` e la cache di navigazione
  `NetworkFirst` esclude gli stessi percorsi: una navigazione verso le API va sempre alla rete e
  un file autenticato non finisce in cache;
- il frontend non naviga più verso `/api`: scarica il file con `fetch` + Bearer (refresh compreso)
  e lo apre come `blob:` in una scheda aperta subito al tocco (`src/util/openBlob.ts`);
- il backend lo serve con `Content-Disposition: inline` e `Cache-Control: private, no-store`.

## Aggiornare il service worker sui telefoni

Il service worker usa `registerType: 'prompt'`: una versione nuova si installa in background e
aspetta il consenso dell'utente.

1. Apri l'app (o ricaricala) con il telefono in rete: il browser scarica il nuovo `sw.js`
   (nginx lo serve senza cache).
2. Compare il banner "Nuova versione disponibile", anche con l'app già aperta. Tocca
   "Aggiorna ora": il nuovo service worker prende il controllo e la pagina si ricarica da sola.
3. Se il banner non compare: chiudi tutte le schede dell'app (e l'app installata sulla
   schermata Home), riaprila e attendi qualche secondo; se serve, ricarica una volta.

### Se un telefono resta bloccato su una versione vecchia

Sintomi: il banner non compare mai, oppure un difetto già corretto (es. "Apri file") si
ripresenta. In ordine, dal meno invasivo:

- Android (Chrome): menu ⋮ → Impostazioni → Impostazioni sito → Tutti i siti → l'indirizzo
  del server (es. `192.168.178.33`) → "Cancella e reimposta". Poi riapri l'indirizzo e accedi.
  Un'app installata sulla Home va rimossa e reinstallata se continua ad aprire la versione vecchia.
- iPhone (Safari): Impostazioni → Safari → Avanzate → Dati dei siti web → cerca l'indirizzo
  del server → Elimina. Un'app aggiunta alla schermata Home ha dati propri: eliminala (tieni
  premuto → Elimina) e aggiungila di nuovo da Safari.
- Controllo: con Android collegato a un computer, `chrome://inspect` → il dispositivo →
  Application → Service Workers mostra la versione attiva e permette "Unregister".

Cancellare i dati del sito elimina solo la cache locale e la sessione (si rientra con le
credenziali): i dati sono sul server.