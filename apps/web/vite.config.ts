import { paraglideVitePlugin } from '@inlang/paraglide-js';
import { paraglideOptions, pseudoLocale } from '@ocopus/i18n/paraglide.options';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { swHeaders } from './sw-headers.js';
import { barrelImports } from './vite-plugins/barrel-imports.js';
import { precacheScope } from './vite-plugins/precache-scope.js';

// The en-XA pseudo-locale (`I18N_PSEUDO=1`) is for `vite dev` and the
// Playwright overflow smoke only; a shipped build must never carry it.
if (pseudoLocale && process.argv.includes('build')) {
  throw new Error('I18N_PSEUDO=1 is for vite dev only; unset it to build.');
}

// Dev only: the browser calls the API same-origin (`PUBLIC_API_BASE` empty) and
// Vite forwards /api/** (REST, Better Auth at /api/auth, customer auth) to it.
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:3000';
// Dev only: where `/ingest` (product analytics) goes; PostHog Cloud EU by default.
const ingestTarget = process.env.POSTHOG_INGEST_UPSTREAM || 'https://eu.i.posthog.com';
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

/**
 * Build-time constants (`$lib/platform.ts`, TAURI-02): the target (`node` or
 * `spa`, see `svelte.config.js`) and `PUBLIC_DISTRIBUTION`
 * (native-apps-brief §5.3), baked into this artefact.
 */
const define = {
  __OCOPUS_KIT_TARGET__: JSON.stringify(process.env.KIT_TARGET === 'spa' ? 'spa' : 'node'),
  __OCOPUS_DISTRIBUTION__: JSON.stringify(process.env.PUBLIC_DISTRIBUTION ?? ''),
};

export default defineConfig({
  // Paraglide (i18n): compiles packages/i18n/messages into the package's
  // src/paraglide on start and on every message edit, with the same options
  // as its turbo `build`, so `vite dev` picks up a new string at once.
  plugins: [
    paraglideVitePlugin(paraglideOptions),
    tailwindcss(),
    sveltekit(),
    serviceWorkerHeaders,
    barrelImports(),
    precacheScope(),
  ],
  define,
  // Source maps only for the PostHog upload (PostHog plan PR 6): `hidden`
  // (no sourceMappingURL in the shipped JS), uploaded and then deleted by
  // `scripts/sourcemaps.mjs`, which also fails the build if any is left.
  build: { sourcemap: process.env.POSTHOG_SOURCEMAPS === 'upload' ? 'hidden' : false },
  // The app builds (APK cold start): no `<link rel=modulepreload>` per
  // dependency of each lazily loaded route. Vite's helper built one link per
  // file (about 300 for the till) on the main thread, ~0.2 s on the tablet,
  // to prefetch files that are local in the app anyway; the module loader
  // still fetches every import. CSS of lazy routes is still loaded first.
  // The web build keeps preloading (its files come over the network).
  ...(process.env.KIT_TARGET === 'spa'
    ? { environments: { client: { build: { modulePreload: false } } } }
    : {}),
  // @ocopus/i18n is source-only TS plus generated JS: SSR runs it through
  // Vite (never Node's own loader), so the request middleware and every
  // message share one Paraglide runtime and its per-request locale.
  ssr: { noExternal: ['@ocopus/i18n'] },
  server: {
    port: Number(process.env.PORT ?? 5173),
    allowedHosts,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false, ws: true },
      // Realtime (`/orders` namespace, PRD 00 §9): the socket connects same-origin too.
      '/socket.io': { target: apiTarget, changeOrigin: false, ws: true },
      // Payment webhooks (Settings › Payment gateways shows this origin in dev).
      '/webhook': { target: apiTarget, changeOrigin: false },
      // Product analytics (PostHog plan §1.8), as the server's `/ingest` does:
      // no cookies or credentials upstream, no cookies back.
      '/ingest': {
        target: ingestTarget,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/ingest/, ''),
        configure: (proxy) => {
          proxy.on('proxyReq', (req) => {
            for (const h of ['cookie', 'authorization', 'x-forwarded-for', 'forwarded', 'referer']) {
              req.removeHeader(h);
            }
          });
          proxy.on('proxyRes', (res) => {
            delete res.headers['set-cookie'];
          });
        },
      },
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.dom.test.ts'],
          environment: 'node',
        },
      },
      {
        // Components mounted in jsdom (`*.dom.test.ts`): Svelte's browser
        // build, not its server one.
        extends: true,
        resolve: { conditions: ['browser'] },
        test: { name: 'dom', include: ['src/**/*.dom.test.ts'], environment: 'jsdom' },
      },
    ],
  },
});
