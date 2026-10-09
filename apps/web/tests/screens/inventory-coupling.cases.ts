import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import { inventoryFixture, setOnHand, type InventoryFixture } from '../e2e/inventory-fixtures';
import { API_URL, BASE_URL, PASSWORD, passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of Inventory phase A, the coupling surfaces
 * (inventory-brief §11.4; inv06–inv10) into docs/frontend/design/screens/
 * inventory: the Recipe section, the no-recipe state, the catalog list's
 * Food cost column and recipe filter, POS stock tiles and the override
 * confirm, and the storefront sold out by stock. 375 / 768 / 1024 / 1280,
 * light and dark. Only this file's own shots (inv06–inv10) are replaced.
 *
 *   SHOTS=inv06 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts inventory-coupling.shots
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/inventory/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };
const ALL = [375, 768, 1024, 1280];
const MINE = /^inv(06|07|08|09|10)-/;
/** A second web server against an API that trusts E2E_BASE_URL (see the e2e spec). */
const WEB_URL = process.env.E2E_WEB_URL ?? BASE_URL;

interface Ctx {
  f: InventoryFixture;
  farmhouse: string;
}

interface Shot {
  name: string;
  path: (ctx: Ctx) => string;
  widths: readonly number[];
  /** `guest`: the public storefront, signed out. */
  as: 'owner' | 'guest';
  act?: (page: Page, ctx: Ctx) => Promise<void>;
  full?: boolean;
}

const toRecipe = async (p: Page) => {
  await p.getByRole('heading', { name: 'Recipe' }).waitFor();
  await p.evaluate(() => {
    const el = document.getElementById('item-recipe');
    if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 16 });
  });
};

const tiles = async (p: Page) => {
  await p.locator('[data-tile]').filter({ hasText: 'Paneer Tikka' }).first().waitFor();
  await p.waitForTimeout(400);
};

const shots: Shot[] = [
  {
    name: 'inv06-recipe-section',
    path: ({ f, farmhouse }) => `${f.host.business.base}/menu/items/${farmhouse}`,
    widths: ALL,
    as: 'owner',
    act: toRecipe,
  },
  {
    name: 'inv06b-recipe-section-full',
    path: ({ f, farmhouse }) => `${f.host.business.base}/menu/items/${farmhouse}`,
    widths: [375, 1280],
    as: 'owner',
    full: true,
    act: toRecipe,
  },
  {
    name: 'inv07-no-recipe',
    path: ({ f }) => `${f.host.business.base}/menu/items/${f.menu.water}`,
    widths: [375, 1280],
    as: 'owner',
    act: toRecipe,
  },
  {
    name: 'inv08-items-food-cost',
    path: ({ f }) => `${f.host.business.base}/menu/items`,
    widths: ALL,
    as: 'owner',
    full: true,
  },
  {
    name: 'inv08b-items-no-recipe-filter',
    path: ({ f }) => `${f.host.business.base}/menu/items?recipe=none`,
    widths: [375, 1280],
    as: 'owner',
    full: true,
  },
  {
    name: 'inv09-pos-stock-tiles',
    path: ({ f }) => `${f.host.business.base}/pos`,
    widths: [768, 1024, 1280],
    as: 'owner',
    act: tiles,
  },
  {
    name: 'inv09b-pos-override-confirm',
    path: ({ f }) => `${f.host.business.base}/pos`,
    widths: [768, 1024, 1280],
    as: 'owner',
    act: async (p) => {
      await tiles(p);
      await p
        .locator('[data-tile-button]')
        .filter({ hasText: 'Paneer Tikka' })
        .filter({ visible: true })
        .first()
        .click();
      await p.getByRole('dialog', { name: 'Sell it anyway?' }).waitFor();
    },
  },
  {
    name: 'inv09c-pos-option-out',
    path: ({ f }) => `${f.host.business.base}/pos`,
    widths: [768, 1024, 1280],
    as: 'owner',
    act: async (p) => {
      await tiles(p);
      await p
        .locator('[data-tile-button]')
        .filter({ hasText: 'Margherita' })
        .filter({ visible: true })
        .first()
        .click();
      await p.getByRole('region', { name: 'Choices for Margherita' }).waitFor();
      await p.getByText('Mint').first().scrollIntoViewIfNeeded();
    },
  },
  {
    name: 'inv10-online-sold-out',
    path: ({ f }) => `/order-online/${f.host.business.slug}`,
    widths: [375, 768],
    as: 'guest',
    full: true,
  },
  {
    name: 'inv10b-online-stale-cart',
    path: ({ f }) => `/order-online/${f.host.business.slug}`,
    widths: [375, 768],
    as: 'guest',
    act: async (p, { f }) => {
      await p.evaluate(() => localStorage.clear());
      await setOnHand(f.host, f.stock.coke, 48, 'piece');
      await p.reload();
      await p.waitForLoadState('networkidle');
      await p.getByRole('button', { name: 'Add Coke (can)' }).first().click();
      await setOnHand(f.host, f.stock.coke, 0, 'piece');
      await p.getByRole('button', { name: /View cart/ }).click();
      await p.getByRole('dialog', { name: 'Your order' }).getByText(/just sold out/).first().waitFor();
    },
  },
];

let cookies: { name: string; value: string; url: string }[] | null = null;
async function login(page: Page, host: Owner) {
  if (WEB_URL === BASE_URL) {
    await signIn(page, host.email);
    await passConsent(page);
    return;
  }
  for (let attempt = 0; attempt < 8 && !cookies; attempt++) {
    const res = await fetch(`${API_URL}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL },
      body: JSON.stringify({ email: host.email, password: PASSWORD }),
    });
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 10_000));
      continue;
    }
    cookies = res.headers.getSetCookie().map((c) => {
      const [pair] = c.split(';');
      const i = pair!.indexOf('=');
      return { name: pair!.slice(0, i), value: pair!.slice(i + 1), url: WEB_URL };
    });
  }
  await page.context().addCookies(cookies ?? []);
}

async function seed(): Promise<Ctx> {
  const f = await inventoryFixture('shots-invc', 'Masala Junction');
  const biz = `/api/v1/business/${f.host.business.id}`;
  await f.host.call('PUT', `${biz}/online-ordering/settings`, {
    enabled: true,
    acceptsTakeaway: true,
    acceptsDelivery: false,
    minOrderAmount: 0,
    acceptedPaymentMethods: ['cash'],
    estimatedPrepTime: 20,
    authEnabled: false,
  });
  // A pizza with every recipe shape: a yield line, a scaled and an own-recipe
  // size, and add-ons.
  const { item } = await f.host.call<{
    item: { id: string; modifiers: { sizes: { id: string; name: string }[]; addOns: { id: string; name: string }[] } };
  }>('POST', `${biz}/menu/items`, {
    name: 'Farmhouse pizza',
    price: 449,
    categoryId: f.menu.mains,
    isVegetarian: true,
    modifiers: {
      sizes: [
        { name: 'Regular', price: 0, sortOrder: 0, isDefault: true },
        { name: 'Large', price: 150, sortOrder: 1 },
        { name: 'Half', price: 0, sortOrder: 2 },
      ],
      addOns: [
        { name: 'Extra cheese', price: 60, sortOrder: 0 },
        { name: 'Jalapeño', price: 30, sortOrder: 1 },
      ],
    },
  });
  const size = (n: string) => item.modifiers.sizes.find((s) => s.name === n)!.id;
  const addOn = (n: string) => item.modifiers.addOns.find((s) => s.name === n)!.id;
  await f.host.call('PUT', `${biz}/menu/items/${item.id}/recipe`, {
    base: {
      lines: [
        { inventoryItemId: f.stock.flour, qty: 250, unit: 'g' },
        { inventoryItemId: f.stock.mozzarella, qty: 80, unit: 'g' },
        { inventoryItemId: f.stock.onion, qty: 40, unit: 'g' },
      ],
    },
    options: [
      { optionId: size('Large'), mode: 'scale', scaleFactor: 1.5 },
      {
        optionId: size('Half'),
        mode: 'replace',
        lines: [
          { inventoryItemId: f.stock.flour, qty: 140, unit: 'g' },
          { inventoryItemId: f.stock.mozzarella, qty: 45, unit: 'g' },
        ],
      },
      { optionId: addOn('Extra cheese'), mode: 'add', lines: [{ inventoryItemId: f.stock.mozzarella, qty: 20, unit: 'g' }] },
    ],
  });
  return { f, farmhouse: item.id };
}

/** The POS and storefront states: Tikka out, Margherita at 5, Mint out, Coke out. */
async function stockForTill(f: InventoryFixture) {
  await setOnHand(f.host, f.stock.paneer, 100, 'g');
  await setOnHand(f.host, f.stock.mozzarella, 400, 'g');
  await setOnHand(f.host, f.stock.onion, 5, 'g');
  await setOnHand(f.host, f.stock.coke, 0, 'piece');
}

async function shoot(browser: Browser, list: Shot[], ctx: Ctx, as: Shot['as']) {
  const context = await browser.newContext({
    baseURL: WEB_URL,
    reducedMotion: 'reduce',
    timezoneId: 'Asia/Kolkata',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  if (WEB_URL !== BASE_URL) {
    await page.route('**/api/**', (route) =>
      route.continue({ headers: { ...route.request().headers(), origin: BASE_URL } }),
    );
  }
  page.on('dialog', (d) => void d.dismiss());
  await page.addInitScript(() => {
    window.print = () => {};
  });
  if (as === 'owner') await login(page, ctx.f.host);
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
          console.warn(`${shot.name} @${width}: ${String(error).split('\n')[0]}`);
        }
        await page.waitForTimeout(500);
        await page.screenshot({
          path: `${ROOT}${shot.name}-${width}-${theme}.png`,
          fullPage: shot.full === true,
        });
        await page.keyboard.press('Escape').catch(() => {});
      }
    }
  }
  await context.close();
}

test('inventory coupling screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  // Only this file's shots: the stock screens (inv01–05, inv20) live here too.
  if (!only) for (const f of readdirSync(ROOT)) if (MINE.test(f) && f.endsWith('.png')) rmSync(`${ROOT}${f}`);
  const pick = (s: Shot) => !only || only.some((o) => s.name.startsWith(o));
  if (!shots.some(pick)) return;
  const ctx = await seed();
  // Catalog first (healthy stock), then the till and storefront states.
  await shoot(browser, shots.filter((s) => pick(s) && s.as === 'owner' && !s.name.startsWith('inv09')), ctx, 'owner');
  await stockForTill(ctx.f);
  await shoot(browser, shots.filter((s) => pick(s) && s.name.startsWith('inv09')), ctx, 'owner');
  await shoot(browser, shots.filter((s) => pick(s) && s.as === 'guest'), ctx, 'guest');
});
