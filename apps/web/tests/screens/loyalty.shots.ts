import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { loyaltyFixture, openOrder, type LoyaltyFixture } from '../e2e/loyalty-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of Customers phase B (customers-brief §12.4,
 * cu09–cu15 as cus10–cus21) into docs/frontend/design/screens/customers, at
 * 375 / 768 / 1024 / 1280, light and dark. The seed business has loyalty and
 * coupons on, so the profile's Loyalty section is in shot.
 *
 *   SHOTS=cus11 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts loyalty.shots
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/customers/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };
const ALL = [375, 768, 1024, 1280] as const;

type Who = 'manager' | 'staff' | 'accountant';
interface Ctx {
  f: LoyaltyFixture;
  /** An open order of Asha's with a coupon and points on it. */
  openOrderId: string;
}
interface Shot {
  name: string;
  path: (ctx: Ctx) => string;
  widths: readonly number[];
  as: Who;
  act?: (page: Page, ctx: Ctx) => Promise<void>;
}

const biz = (c: Ctx) => c.f.host.business.base;
const profile = (c: Ctx, id: string) => `${biz(c)}/customers?customer=${id}`;

/** The till with Asha attached and two thalis on the bill. */
async function tillWithPromotions(p: Page, c: Ctx) {
  await p.getByRole('searchbox', { name: 'Search the menu' }).waitFor();
  // Start from an empty order: the till keeps the cart in browser storage.
  if (await p.getByRole('list', { name: 'Items on the order' }).first().isVisible()) {
    await p.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await p.reload();
    await p.getByRole('searchbox', { name: 'Search the menu' }).waitFor();
  }
  const tile = p.locator('[data-tile-button]').filter({ hasText: 'Veg thali' }).filter({ visible: true }).first();
  await tile.click();
  await tile.click();
  const add = p.getByRole('button', { name: 'Add customer' }).first();
  if (await add.isVisible()) {
    await add.click();
    const sheet = p.getByRole('dialog').last();
    await sheet.getByRole('textbox', { name: /Mobile number/ }).fill(c.f.asha.phone.slice(3));
    await sheet.getByRole('button', { name: 'Find customer' }).click();
    await sheet.getByRole('button', { name: 'Attach to sale' }).click();
  }
  await p.locator('[data-customer-loyalty]').first().waitFor();
  await p.waitForTimeout(800);
}

const shots: Shot[] = [
  {
    name: 'cus10a-pos-customer-points',
    path: (c) => `${biz(c)}/pos`,
    widths: [768, 1024, 1280],
    as: 'manager',
    act: tillWithPromotions,
  },
  {
    name: 'cus10b-pos-redeem-sheet',
    path: (c) => `${biz(c)}/pos`,
    widths: [768, 1024, 1280],
    as: 'manager',
    act: async (p, c) => {
      await tillWithPromotions(p, c);
      await p.getByRole('button', { name: /Redeem points/ }).first().click();
      await p.waitForTimeout(800);
    },
  },
  {
    name: 'cus10c-pos-coupon-applied',
    path: (c) => `${biz(c)}/pos`,
    widths: [768, 1024, 1280],
    as: 'manager',
    act: async (p, c) => {
      await tillWithPromotions(p, c);
      await p.getByRole('button', { name: 'Apply coupon' }).first().click();
      const d = p.getByRole('dialog').last();
      await d.getByRole('textbox', { name: /Coupon code/ }).fill('WELCOME10');
      await d.getByRole('button', { name: /^Apply/ }).click();
      await p.waitForTimeout(1500);
    },
  },
  { name: 'cus11a-loyalty-overview', path: (c) => `${biz(c)}/loyalty`, widths: ALL, as: 'manager' },
  {
    name: 'cus11b-loyalty-overview-accountant',
    path: (c) => `${biz(c)}/loyalty`,
    widths: [375, 1280],
    as: 'accountant',
  },
  { name: 'cus12a-loyalty-tiers', path: (c) => `${biz(c)}/loyalty/tiers`, widths: [375, 768, 1280], as: 'manager' },
  {
    name: 'cus12b-loyalty-promotions',
    path: (c) => `${biz(c)}/loyalty/promotions`,
    widths: [375, 768, 1280],
    as: 'manager',
  },
  {
    name: 'cus12c-promotion-dialog',
    path: (c) => `${biz(c)}/loyalty/promotions`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('button', { name: /New promotion/ }).first().click();
      await p.waitForTimeout(600);
    },
  },
  {
    name: 'cus13-settings-loyalty-redemption',
    path: (c) => `${biz(c)}/settings/loyalty`,
    widths: [375, 1280],
    as: 'manager',
  },
  { name: 'cus14a-coupons-list', path: (c) => `${biz(c)}/coupons`, widths: ALL, as: 'manager' },
  {
    name: 'cus14b-coupons-archived',
    path: (c) => `${biz(c)}/coupons?status=archived`,
    widths: [375, 1280],
    as: 'manager',
  },
  { name: 'cus15a-coupon-builder', path: (c) => `${biz(c)}/coupons/new`, widths: [375, 768, 1280], as: 'manager' },
  {
    name: 'cus15b-coupon-detail-redemptions',
    path: (c) => `${biz(c)}/coupons/${c.f.coupons.welcome}`,
    widths: [375, 768, 1280],
    as: 'manager',
  },
  {
    name: 'cus16a-profile-loyalty',
    path: (c) => profile(c, c.f.asha.id),
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      await p
        .getByRole('heading', { name: 'Loyalty' })
        .first()
        .evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await p.waitForTimeout(400);
    },
  },
  {
    name: 'cus16b-adjust-dialog',
    path: (c) => profile(c, c.f.asha.id),
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('button', { name: /^Adjust/ }).first().click();
      await p.waitForTimeout(500);
    },
  },
  {
    name: 'cus16c-profile-loyalty-staff',
    path: (c) => profile(c, c.f.asha.id),
    widths: [375, 1280],
    as: 'staff',
    act: async (p) => {
      await p
        .getByRole('heading', { name: 'Loyalty' })
        .first()
        .evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await p.waitForTimeout(400);
    },
  },
  {
    name: 'cus17-coupons-staff-forbidden',
    path: (c) => `${biz(c)}/coupons`,
    widths: [375, 1280],
    as: 'staff',
  },
];

async function login(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, email);
      break;
    } catch (error) {
      if (attempt >= 6) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);
}

async function shoot(browser: Browser, list: Shot[], ctx: Ctx, email: string) {
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'Asia/Kolkata' });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await login(page, email);
  for (const shot of list) {
    for (const width of shot.widths) {
      if (!WIDTHS.includes(width)) continue;
      for (const theme of THEMES) {
        await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(shot.path(ctx));
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await settle(page);
        try {
          await shot.act?.(page, ctx);
        } catch (error) {
          console.warn(`${shot.name} @${width}: ${String(error).split('\n').slice(0, 4).join(' | ')}`);
        }
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${ROOT}${shot.name}-${width}-${theme}.png` });
        await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
      }
    }
  }
  await context.close();
}

test('loyalty and coupons screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  // Phase B shots only (cus10–cus17); phase A's cus01–cus09 and phase C's cus18+ are kept.
  if (!only) for (const f of readdirSync(ROOT)) if (/^cus1[0-7]/.test(f) && f.endsWith('.png')) rmSync(`${ROOT}${f}`);
  const f = await loyaltyFixture(`shots-loy-${Date.now()}`, 'Masala Junction');
  // A used coupon with one released use, for the redemptions ledger.
  const used = await openOrder(f.host, f.ravi.id, f.menu.thali, 280, 2, { couponCode: 'WELCOME10' });
  await f.host.call('PATCH', `/api/v1/business/${f.host.business.id}/orders/${used}/status`, {
    status: 'cancelled',
    reason: 'Customer left',
  });
  const openOrderId = await openOrder(f.host, f.asha.id, f.menu.paneer, 260, 2, {
    couponCode: 'WELCOME10',
    loyaltyRedemption: { points: 200 },
  });
  const ctx: Ctx = { f, openOrderId };
  const emails: Record<Who, string> = {
    manager: f.manager.email,
    staff: f.staff.email,
    accountant: f.accountant.email,
  };
  for (const who of ['manager', 'staff', 'accountant'] as const) {
    const batch = shots.filter((s) => s.as === who && (!only || only.some((o) => s.name.startsWith(o))));
    if (batch.length) await shoot(browser, batch, ctx, emails[who]);
  }
});
