import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { routeFood, storeOwner, type StoreSeed } from '../e2e/store-fixtures';
import { rasoiHouse, routeCover } from '../e2e/guest-customization-fixtures';
import {
  completeOrder,
  forgetGuest,
  placeOnlineOrder,
  signInGuest,
  testPhone,
  type GuestAccount,
} from '../e2e/guest-hub-fixtures';

/**
 * Design-review screenshots of the customer hub and account (CX3,
 * consumer-pages-plan v2): the hub signed out (empty, with device history and
 * a live order) and signed in, the account's pages, and `/<slug>/account`,
 * at 390 and 1280 px, light and dark, in English, Hindi and Marathi. Writes
 * into `CX3_SHOTS_DIR` (default `docs/frontend/design/screens/cx3-guest`).
 * Run on the guest host:
 *
 *   E2E_GUEST_ORIGIN=http://127.0.0.1:5393 E2E_API_URL=http://localhost:3392 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts \
 *     tests/screens/cx3-guest.shots.ts
 */

const DIR =
  process.env.CX3_SHOTS_DIR ??
  fileURLToPath(new URL('../../../../docs/frontend/design/screens/cx3-guest/', import.meta.url));
const GUEST = process.env.E2E_GUEST_ORIGIN ?? process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const ONLY = process.env.CX3_SHOTS_ONLY ?? '';
const SIZES = [
  [390, 844],
  [1280, 800],
] as const;
const THEMES = ['light', 'dark'] as const;
type Lang = 'en' | 'hi' | 'mr';

let apla: StoreSeed;
let rasoi: StoreSeed;
/** Open around the clock (Rasoi keeps opening hours, so it can be closed when this runs). */
let chai: StoreSeed;
let account: GuestAccount | null = null;
let liveToken = '';

const pause = () => new Promise((r) => setTimeout(r, 2100));

async function guestPage(browser: Browser, width: number, height: number, theme: 'light' | 'dark', lang: Lang): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: width < 768 ? 2 : 1,
    colorScheme: theme,
    reducedMotion: 'reduce',
    locale: lang === 'en' ? 'en-IN' : `${lang}-IN`,
    ...(width < 768 && { isMobile: true, hasTouch: true }),
  });
  const page = await context.newPage();
  await routeFood(page);
  await routeCover(page);
  return page;
}

async function shoot(page: Page, name: string) {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(DIR, `${name}.png`), fullPage: true });
}

const q = (lang: Lang) => (lang === 'en' ? '' : `?lang=${lang}`);

test.beforeAll(async () => {
  mkdirSync(DIR, { recursive: true });
  const tag = Date.now();
  apla = await storeOwner(`cx3-shots-a-${tag}`, 'Apla Adda');
  rasoi = await rasoiHouse(`cx3-shots-b-${tag}`);
  chai = await storeOwner(`cx3-shots-c-${tag}`, 'Chai Point');
});

test.afterAll(async () => {
  if (account) await forgetGuest(account);
});

test('signed out', async ({ browser }) => {
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) {
      for (const lang of ['en', 'hi', 'mr'] as const) {
        if (lang !== 'en' && theme === 'dark') continue;
        const page = await guestPage(browser, width, height, theme, lang);
        const tag = `${width}-${theme}-${lang}`;
        if (!ONLY || ONLY === 'empty') {
          await page.goto(`${GUEST}/${q(lang)}`);
          await shoot(page, `hub-empty-${tag}`);
        }
        // Device history: two places and an order being followed.
        await page.goto(`${GUEST}/${rasoi.slug}${q(lang)}`);
        await pause();
        await page.goto(`${GUEST}/${apla.slug}${q(lang)}`);
        if (!liveToken) {
          liveToken = (await placeOnlineOrder(page.request, GUEST, apla, { name: 'Meera', phone: testPhone() })).trackingToken;
        }
        await page.goto(`${GUEST}/track/${liveToken}${q(lang)}`);
        await pause();
        await page.goto(`${GUEST}/${q(lang)}`);
        await shoot(page, `hub-device-${tag}`);
        await page.goto(`${GUEST}/${apla.slug}/menu${q(lang)}`);
        await shoot(page, `menu-live-pill-${tag}`);
        await pause();
        await page.goto(`${GUEST}/account${q(lang)}`);
        await shoot(page, `account-signed-out-${tag}`);
        await page.context().close();
        await pause();
      }
    }
  }
});

test('signed in', async ({ browser }) => {
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) {
      for (const lang of ['en', 'hi', 'mr'] as const) {
        if (lang !== 'en' && (theme === 'dark' || width > 400)) continue;
        const page = await guestPage(browser, width, height, theme, lang);
        if (!account) {
          for (const s of [apla, chai]) {
            await s.host.call('PUT', `/api/v1/business/${s.host.business.id}/online-ordering/settings`, { authEnabled: true });
          }
          account = await signInGuest(page, GUEST, 'Asha Rao');
          const done = await placeOnlineOrder(page.request, GUEST, apla, { name: account.name, phone: account.phone });
          await placeOnlineOrder(page.request, GUEST, chai, { name: account.name, phone: account.phone });
          await completeOrder(done.orderId);
        } else {
          const { db } = await import('../e2e/guest-hub-fixtures');
          const headers = { origin: GUEST, 'content-type': 'application/json' };
          await page.request.post(`${GUEST}/api/customer-auth/phone-number/send-otp`, { headers, data: { phoneNumber: account.phone } });
          const row = await db((c) =>
            c.query<{ value: string }>('select value from end_customer_verifications where identifier = $1 order by created_at desc limit 1', [account!.phone]),
          );
          await page.request.post(`${GUEST}/api/customer-auth/phone-number/verify`, {
            headers,
            data: { phoneNumber: account.phone, code: (row.rows[0]?.value ?? '').split(':')[0] },
          });
        }
        const tag = `${width}-${theme}-${lang}`;
        for (const [name, path] of [
          ['hub', '/'],
          ['account', '/account'],
          ['orders', '/account/orders'],
          ['addresses', '/account/addresses'],
          ['rewards', '/account/rewards'],
          ['notifications', '/account/notifications'],
          ['privacy', '/account/privacy'],
          ['scoped', `/${chai.slug}/account`],
        ] as const) {
          if (ONLY && ONLY !== name) continue;
          await page.goto(`${GUEST}${path}${q(lang)}`);
          if (name === 'orders') {
            await page.getByTestId('orders-past').getByRole('button').first().click().catch(() => undefined);
          }
          if (name === 'addresses') {
            await page.getByRole('button', { name: /Add address|पता जोड़ें|पत्ता जोडा/ }).first().click();
            await page.waitForTimeout(800);
          }
          await shoot(page, `in-${name}-${tag}`);
          await pause();
        }
        await page.context().close();
      }
    }
  }
});
