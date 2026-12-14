import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(() => {
  const isGitHubPages = process.env.GITHUB_PAGES === 'true';
  // Target del proxy dev: SOLO l'origine (schema://host:porta) di VITE_API_BASE.
  // VITE_API_BASE include già /api/v1 (es. http://localhost:8010/api/v1): usarlo come
  // target intero produceva /api/v1/api/v1/... (audit D02).
  const apiBase = process.env.VITE_API_BASE;
  const proxyTarget = apiBase && /^https?:\/\//.test(apiBase) ? new URL(apiBase).origin : 'http://localhost:8009';

  return {
    base: isGitHubPages ? '/lab-inventory-app/' : '/',
    plugins: [
      react(),
      VitePWA({
        registerType: 'prompt',
        injectRegister: false,
        manifest: {
          name: 'Lab Inventory PWA',
          short_name: 'Inventario',
          description: 'Gestione inventario e ricette per laboratori alimentari',
          start_url: './',
          scope: './',
          display: 'standalone',
          background_color: '#fdfdfd',
          theme_color: '#2563eb',
          icons: [
            {
              src: 'pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: 'pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
            },
          ],
        },
        workbox: {
          cleanupOutdatedCaches: true,
          // D41: una navigazione verso le API (es. il file di un documento aperto in una scheda)
          // o verso /health e /ready va alla rete, mai a index.html. Senza questa lista il
          // NavigationRoute del precache rispondeva con l'app a ogni navigazione.
          navigateFallbackDenylist: [/\/api\//, /\/health$/, /\/ready$/],
          runtimeCaching: [
            {
              // Navigazioni dell'app: rete prima, cache se offline. Mai le API (file autenticati).
              urlPattern: ({ request, url }) =>
                request.mode === 'navigate' && !/\/api\/|\/health$|\/ready$/.test(url.pathname),
              handler: 'NetworkFirst',
              options: {
                cacheName: 'navigation-cache',
              },
            },
          ],
        },
      }),
    ],
    server: {
      port: Number(process.env.VITE_PORT) || 5173,
      proxy: {
        '/api/v1': {
          target: proxyTarget,
          changeOrigin: true,
          secure: false,
        },
        '/health': {
          target: proxyTarget,
          changeOrigin: true,
          secure: false,
        },
      },
    },
  };
});