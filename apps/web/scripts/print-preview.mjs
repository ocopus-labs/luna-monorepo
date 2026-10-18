#!/usr/bin/env node
/**
 * i18n PR 3: renders sample KOTs and bills in en/hi/mr (58 and 80 mm) through
 * the real encoder in headless Chromium (the same engine as the Android
 * WebView and the Windows app) and saves what the paper would show, so
 * Devanagari shaping (conjuncts, matras) can be checked without a printer.
 *
 *   pnpm --filter web exec node scripts/print-preview.mjs <out-dir>
 *
 * Needs `pnpm --filter @ocopus/i18n build` and `pnpm --filter @ocopus/print
 * build` first, and the Playwright Chromium (`playwright install chromium`).
 * Sends nothing to any printer.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? join(here, '..', 'print-preview'));
mkdirSync(out, { recursive: true });

const work = mkdtempSync(join(tmpdir(), 'luna-print-preview-'));
try {
  await build({
    configFile: false,
    logLevel: 'warn',
    build: {
      outDir: work,
      emptyOutDir: true,
      minify: false,
      lib: {
        entry: join(here, 'print-preview', 'entry.ts'),
        formats: ['iife'],
        name: 'preview',
        fileName: () => 'preview.js',
      },
    },
  });
  const require = createRequire(import.meta.url);
  const fontCss = require.resolve('@fontsource-variable/noto-sans-devanagari/package.json');
  const woff2 = readFileSync(
    join(dirname(fontCss), 'files', 'noto-sans-devanagari-devanagari-wght-normal.woff2'),
  ).toString('base64');
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    @font-face { font-family: 'Noto Sans Devanagari Variable'; font-weight: 100 900; font-display: block;
      src: url(data:font/woff2;base64,${woff2}) format('woff2-variations'); }
  </style></head><body></body></html>`;

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(html);
    await page.addScriptTag({ content: readFileSync(join(work, 'preview.js'), 'utf8') });
    const previews = await page.evaluate(() => window.renderPreviews());
    for (const p of previews) {
      writeFileSync(join(out, p.file), Buffer.from(p.png.split(',')[1], 'base64'));
      console.log(`${p.file.padEnd(34)} ${String(p.bytes).padStart(7)} bytes`);
    }
  } finally {
    await browser.close();
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
