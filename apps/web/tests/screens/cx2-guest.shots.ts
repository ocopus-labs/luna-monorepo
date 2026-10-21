import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { routeFood, storeOwner, type StoreSeed } from '../e2e/store-fixtures';
import { rasoiHouse, routeCover, saffronLane } from '../e2e/guest-customization-fixtures';

/**
 * Design-review screenshots of the customer app's business pages (CX2,
 * consumer-pages-plan v2): the business home, the browse menu, the dish
 * page and the ordering page, for a default business and a themed one,
 * at 390 and 1280 px, light and dark, in English and Hindi. Writes into
 * `CX2_SHOTS_DIR` (default `docs/frontend/design/screens/cx2-guest`).
 * Run on the guest host (short paths):
 *
 *   E2E_GUEST_ORIGIN=http://127.0.0.1:5293 E2E_API_URL=http://localhost:3292 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts \
 *     tests/screens/cx2-guest.shots.ts
 *
 * `CX2_SHOTS_ONLY=order` shoots only the ordering page (the before/after
 * check that it is unchanged but for the header's account button).
 */

const DIR =
  process.env.CX2_SHOTS_DIR ??
  fileURLToPath(new URL('../../../../docs/frontend/design/screens/cx2-guest/', import.meta.url));
const GUEST = process.env.E2E_GUEST_ORIGIN ?? process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const ONLY = process.env.CX2_SHOTS_ONLY ?? '';
const SIZES = [
  [390, 844],
  [1280, 800],
] as const;
const THEMES = ['light', 'dark'] as const;

async function guestPage(
  browser: Browser,
  width: number,
  height: number,
  theme: 'light' | 'dark',
  lang: 'en' | 'hi',
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: width < 768 ? 2 : 1,
    colorScheme: theme,
    reducedMotion: 'reduce',
    locale: lang === 'hi' ? 'hi-IN' : 'en-IN',
    ...(width < 768 && { isMobile: true, hasTouch: true }),
  });
  const page = await context.newPage();
  await routeFood(page);
  await routeCover(page);
  return page;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(400);
}

async function shoot(page: Page, name: string, full = true) {
  await settle(page);
  await page.screenshot({ path: join(DIR, `${name}.png`), fullPage: full });
}

let plain: StoreSeed;
let themed: StoreSeed;
let dark: StoreSeed;

test.beforeAll(async () => {
  mkdirSync(DIR, { recursive: true });
  const tag = Date.now();
  plain = await storeOwner(`cx2-shots-plain-${tag}`, 'Apla Adda');
  themed = await rasoiHouse(`cx2-shots-themed-${tag}`);
  dark = await saffronLane(`cx2-shots-dark-${tag}`);
  // Hindi offered on the themed business, so the switch and hi text show.
  const biz = `/api/v1/business/${themed.host.business.id}`;
  const current = await themed.host.call<{ version: number }>('GET', `${biz}/storefront/settings`);
  await themed.host.call('PUT', `${biz}/storefront/settings`, {
    expectedVersion: current.version,
    languages: { offered: ['en', 'hi', 'mr'], default: 'en' },
  });
});

const pages = (seed: StoreSeed) =>
  [
    ['order', `/${seed.slug}`],
    ['home', `/${seed.slug}/home`],
    ['menu', `/${seed.slug}/menu`],
    ['dish', `/${seed.slug}/i/${seed.items.biryani ?? seed.items.chai}`],
    ['dish-plain', `/${seed.slug}/i/${seed.items.chai}`],
  ] as const;

test('business pages', async ({ browser }) => {
  for (const [label, seed] of [
    ['plain', () => plain],
    ['themed', () => themed],
    ['forced-dark', () => dark],
  ] as const) {
    for (const [width, height] of SIZES) {
      for (const theme of THEMES) {
        if (label === 'forced-dark' && theme === 'dark') continue;
        for (const lang of ['en', 'hi'] as const) {
          if (lang === 'hi' && (label !== 'themed' || theme === 'dark')) continue;
          const page = await guestPage(browser, width, height, theme, lang);
          for (const [name, path] of pages(seed())) {
            if (ONLY && name !== ONLY) continue;
            const q = lang === 'hi' ? '?lang=hi' : '';
            await page.goto(`${GUEST}${path}${q}`);
            await shoot(page, `${label}-${name}-${width}-${theme}-${lang}`);
          }
          await page.context().close();
        }
      }
    }
  }
});
