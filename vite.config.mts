import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(() => {
  const isGitHubPages = process.env.GITHUB_PAGES === 'true';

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
          runtimeCaching: [
            {
              urlPattern: ({ request }) => request.mode === 'navigate',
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
          target: process.env.VITE_API_BASE || 'http://localhost:8009',
          changeOrigin: true,
          secure: false,
        },
        '/health': {
          target: process.env.VITE_API_BASE || 'http://localhost:8009',
          changeOrigin: true,
          secure: false,
        },
      },
    },
  };
});