import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { swHeaders } from './sw-headers.js';

// Dev only: the browser calls the API same-origin (`PUBLIC_API_BASE` empty) and
// Vite forwards /api/** (REST, Better Auth at /api/auth, customer auth) to it.
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:3000';
// Extra hosts the dev server answers to (a tunnel, a LAN name), comma-separated.
const allowedHosts = (process.env.VITE_ALLOWED_HOSTS ?? '')
  .split(',')
  .map((h) => h.trim())
  .filter(Boolean);

/**
 * `vite preview` (the live tunnel setup) serves `/service-worker.js` as a
 * static file before SvelteKit's `handle`, so its headers are set here
 * (pwa-brief §4.8, PWA-07). `node server.js` gets the same from `server.js`.
 */
const serviceWorkerHeaders: Plugin = {
  name: 'ocopus:service-worker-headers',
  configurePreviewServer(server) {
    server.middlewares.use((req, res, next) => {
      swHeaders(req.url, (name, value) => res.setHeader(name, value));
      next();
    });
  },
};

export default defineConfig({
  plugins: [tailwindcss(), sveltekit(), serviceWorkerHeaders],
  server: {
    port: Number(process.env.PORT ?? 5173),
    allowedHosts,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false, ws: true },
      // Realtime (`/orders` namespace, PRD 00 §9): the socket connects same-origin too.
      '/socket.io': { target: apiTarget, changeOrigin: false, ws: true },
      // Payment webhooks (Settings › Payment gateways shows this origin in dev).
      '/webhook': { target: apiTarget, changeOrigin: false },
    },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
