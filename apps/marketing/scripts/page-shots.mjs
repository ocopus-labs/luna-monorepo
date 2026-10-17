/**
 * Full-page screenshots of the built site for the design record
 * (docs/frontend/design/screens/marketing/m-<page>-<width>-<scheme>.png).
 * Needs `astro preview` (default :4321; PAGE_SHOTS_URL overrides the origin).
 *
 *   node scripts/page-shots.mjs [--dark] [--dark-all] [--widths=390,1440]
 *     [--only=home,pricing] [--out=<dir>] [--prefix=m-]
 *
 * The site is light-only by design (brief §3.0); `--dark` captures the home
 * page with prefers-color-scheme: dark to show that nothing changes, and
 * `--dark-all` every page.
 */
import { mkdirSync } from 'node:fs';
import { chromium } from '@playwright/test';

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const OUT = arg('out') ?? '../../docs/frontend/design/screens/marketing';
const PREFIX = arg('prefix') ?? 'm-';
const ORIGIN = process.env.PAGE_SHOTS_URL ?? 'http://localhost:4321';
const PAGES = {
  home: '/',
  pricing: '/pricing',
  contact: '/contact',
  privacy: '/privacy',
  terms: '/terms',
  dpa: '/dpa',
  security: '/security',
  subprocessors: '/subprocessors',
  credits: '/credits',
  '404': '/404',
  // Content templates (brief §3.1): one of each, plus the hubs.
  features: '/features',
  'feature-pos-billing': '/features/pos-billing',
  'feature-qr-table-ordering': '/features/qr-table-ordering',
  for: '/for',
  'for-cafes': '/for/cafes',
  compare: '/compare',
  'compare-petpooja': '/compare/petpooja',
  guides: '/guides',
  'guide-gst-on-restaurant-bills': '/guides/gst-on-restaurant-bills',
  glossary: '/glossary',
  faq: '/faq',
};
const only = arg('only')?.split(',');
const custom = arg('widths')?.split(',').map(Number);
const WIDTHS = custom ?? (process.argv.includes('--wide-only') ? [1280] : [375, 768, 1280]);
const darkAll = process.argv.includes('--dark-all');
const dark = darkAll || process.argv.includes('--dark');

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
for (const scheme of dark ? ['light', 'dark'] : ['light']) {
  for (const [name, path] of Object.entries(PAGES)) {
    if (only && !only.includes(name)) continue;
    if (scheme === 'dark' && !darkAll && name !== 'home') continue;
    // New templates are recorded at 375 and 1280 only.
    const widths = !custom && Object.keys(PAGES).indexOf(name) > 6 ? WIDTHS.filter((w) => w !== 768) : WIDTHS;
    for (const width of widths) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: scheme, reducedMotion: 'reduce' });
      await page.goto(`${ORIGIN}${path}`, { waitUntil: 'networkidle' });
      // Load every lazy screenshot before the full-page capture.
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 600) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 60));
        }
        // A lazy image inside a hidden block (display: none) never loads: cap the wait.
        const settle = (i) => (i.complete ? i.decode().catch(() => {}) : new Promise((r) => (i.onload = i.onerror = r)));
        await Promise.race([Promise.all([...document.images].map(settle)), new Promise((r) => setTimeout(r, 4000))]);
        window.scrollTo(0, 0);
      });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${OUT}/${PREFIX}${name}-${width}-${scheme}.png`, fullPage: true });
      await page.close();
      console.log(`${PREFIX}${name}-${width}-${scheme}.png`);
    }
  }
}
await browser.close();
