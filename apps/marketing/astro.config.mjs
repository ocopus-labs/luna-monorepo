// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { resolveBrand } from '@ocopus/brand';
import { fileURLToPath } from 'node:url';
import { siteFiles } from './scripts/site-files.mjs';
import { contentLastmod } from './scripts/lastmod.mjs';

// Build env only (never a .env file in this app): brand overrides, the API
// origin for the build-time plans fetch, analytics. Validated again, with
// zod, in src/lib/config.ts.
const brand = resolveBrand(process.env);
const lastmod = contentLastmod(fileURLToPath(new URL('.', import.meta.url)));

export default defineConfig({
  site: brand.siteUrl,
  trailingSlash: 'never',
  output: 'static',
  build: {
    format: 'file',
    // Small processed scripts are inlined; their hashes go into the CSP.
    inlineStylesheets: 'auto',
  },
  server: { port: 4321, host: 'localhost' },
  devToolbar: { enabled: false },
  prefetch: false,
  integrations: [
    sitemap({
      filter: (page) => !/\/404\/?$/.test(page),
      // lastmod from each entry's `updated` (scripts/lastmod.mjs); none where there's no real date.
      serialize(item) {
        const path = new URL(item.url).pathname.replace(/\/$/, '') || '/';
        const day = lastmod.get(path);
        return day ? { ...item, lastmod: day } : item;
      },
    }),
    siteFiles(),
  ],
  vite: {
    plugins: [tailwindcss()],
    resolve: {
      alias: {
        // The domain package's dist is one bundled file, so the islands would
        // carry all of it (roles, permissions…). Its source is per-module and
        // side-effect free, so only what a demo uses ships. The browser entry
        // (no capability manifest, TAURI-01) is listed first: an alias key
        // also matches its subpaths.
        '@ocopus/domain/browser': fileURLToPath(
          new URL('../../packages/domain/src/browser.ts', import.meta.url),
        ),
        '@ocopus/domain': fileURLToPath(new URL('../../packages/domain/src/index.ts', import.meta.url)),
      },
    },
    build: {
      // Keep the demo chunks separate and readable for the budget check.
      assetsInlineLimit: 4096,
      // No preload helper in the entry (~0.7 KB): the demo chunks carry no
      // CSS (it's all in the page stylesheet), so there's nothing to preload.
      modulePreload: false,
    },
  },
});
