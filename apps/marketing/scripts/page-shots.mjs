/**
 * Full-page screenshots of the built site for the design record
 * (docs/frontend/design/screens/marketing/m-<page>-<width>-<scheme>.png).
 * Needs `astro preview` on :4321.
 *
 *   node scripts/page-shots.mjs [--dark]
 *
 * The site is light-only by design (brief §3.0); `--dark` captures the home
 * page with prefers-color-scheme: dark to show that nothing changes.
 */
import { chromium } from '@playwright/test';

const OUT = '../../docs/frontend/design/screens/marketing';
const PAGES = {
  home: '/',
  pricing: '/pricing',
  contact: '/contact',
  privacy: '/privacy',
  terms: '/terms',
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
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
const WIDTHS = process.argv.includes('--wide-only') ? [1280] : [375, 768, 1280];
const dark = process.argv.includes('--dark');

const browser = await chromium.launch();
for (const scheme of dark ? ['light', 'dark'] : ['light']) {
  for (const [name, path] of Object.entries(PAGES)) {
    if (only && !only.includes(name)) continue;
    if (scheme === 'dark' && name !== 'home') continue;
    // New templates are recorded at 375 and 1280 only.
    const widths = Object.keys(PAGES).indexOf(name) > 5 ? WIDTHS.filter((w) => w !== 768) : WIDTHS;
    for (const width of widths) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: scheme, reducedMotion: 'reduce' });
      await page.goto(`http://localhost:4321${path}`, { waitUntil: 'networkidle' });
      // Load every lazy screenshot before the full-page capture.
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 600) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 60));
        }
        await Promise.all([...document.images].map((i) => (i.complete ? i.decode().catch(() => {}) : new Promise((r) => (i.onload = i.onerror = r)))));
        window.scrollTo(0, 0);
      });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${OUT}/m-${name}-${width}-${scheme}.png`, fullPage: true });
      await page.close();
      console.log(`m-${name}-${width}-${scheme}.png`);
    }
  }
}
await browser.close();
