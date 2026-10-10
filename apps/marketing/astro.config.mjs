// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import svelte from '@astrojs/svelte';
import tailwindcss from '@tailwindcss/vite';
import { resolveBrand } from '@ocopus/brand';
import { siteFiles } from './scripts/site-files.mjs';

// Build env only (never a .env file in this app): brand overrides, the API
// origin for the build-time plans fetch, analytics. Validated again, with
// zod, in src/lib/config.ts.
const brand = resolveBrand(process.env);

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
  preview: { port: 4321, host: 'localhost' },
  devToolbar: { enabled: false },
  prefetch: false,
  integrations: [
    svelte(),
    sitemap({
      filter: (page) => !/\/404\/?$/.test(page),
    }),
    siteFiles(),
  ],
  vite: {
    plugins: [tailwindcss()],
    build: {
      // Keep the demo chunks separate and readable for the budget check.
      assetsInlineLimit: 4096,
    },
  },
});
