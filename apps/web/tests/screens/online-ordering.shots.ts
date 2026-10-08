import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { API_URL } from '../e2e/support';
import { routeFood, seatTable, storeOwner, tableAt, type StoreSeed } from '../e2e/store-fixtures';

/**
 * Design-review screenshots of online ordering, QR ordering, the tracker and
 * the account (docs/frontend/design/screens/online-ordering), against the
 * U01 reference: each screen at 375 / 430 / 768 / 1280, light and dark.
 *
 *   SHOTS=menu,item WIDTHS=375 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts online-ordering
 */

const OUT = fileURLToPath(new URL('../../../../docs/frontend/design/screens/online-ordering/', import.meta.url));
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 430, 768, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const ONLY = process.env.SHOTS?.split(',');
const HEIGHT: Record<number, number> = { 375: 812, 430: 932, 768: 1024, 1280: 800 };

interface Shot {
  name: string;
  url: (s: Ctx) => string;
  setup?: (page: Page, s: Ctx) => Promise<unknown>;
  act?: (page: Page, width: number, s: Ctx) => Promise<void>;
  fullPage?: boolean;
}

interface Ctx {
  seed: StoreSeed;
  token: string;
  deliveryToken: string;
}

async function addQuinoa(p: Page) {
  await p.getByRole('button', { name: 'Add Quinoa power bowl' }).first().click();
  const sheet = p.getByRole('dialog', { name: 'Quinoa power bowl' });
  await sheet.getByRole('radio', { name: /Large/ }).click();
  await sheet.getByText('Paneer cubes').click();
  await sheet.getByRole('button', { name: /Add to cart/ }).click();
  await sheet.waitFor({ state: 'hidden' });
}

async function addSimple(p: Page, name: string) {
  await p.getByRole('button', { name: `Add ${name}` }).first().click();
}

const shots: Shot[] = [
  { name: 'menu', url: (s) => `/order-online/${s.seed.slug}` },
  { name: 'menu-full', url: (s) => `/order-online/${s.seed.slug}`, fullPage: true },
  {
    name: 'item-sheet',
    url: (s) => `/order-online/${s.seed.slug}`,
    act: async (p) => {
      await p.getByRole('button', { name: 'Add Quinoa power bowl' }).first().click();
      await p.getByRole('dialog', { name: 'Quinoa power bowl' }).waitFor();
    },
  },
  {
    name: 'menu-with-cart',
    url: (s) => `/order-online/${s.seed.slug}`,
    act: async (p) => {
      await addQuinoa(p);
      await addSimple(p, 'Masala chai');
      await p.waitForTimeout(800);
    },
  },
  {
    name: 'cart-sheet',
    url: (s) => `/order-online/${s.seed.slug}`,
    act: async (p, w) => {
      await addQuinoa(p);
      await addSimple(p, 'Cafe latte');
      await p.waitForTimeout(800);
      if (w < 1280) {
        await p.getByRole('button', { name: /View cart/ }).click();
        await p.getByRole('dialog', { name: 'Your order' }).waitFor();
        await p.waitForTimeout(400);
      }
    },
  },
  {
    name: 'checkout-takeaway',
    url: (s) => `/order-online/${s.seed.slug}`,
    act: async (p, _w, s) => {
      await addQuinoa(p);
      await addSimple(p, 'Masala chai');
      await p.goto(`/order-online/${s.seed.slug}/checkout`);
      await p.getByLabel('Name').fill('Asha Rao');
      await p.getByLabel('Mobile number').fill('98765 43210');
      await p.waitForTimeout(900);
    },
  },
  {
    name: 'checkout-delivery',
    url: (s) => `/order-online/${s.seed.slug}`,
    act: async (p, _w, s) => {
      await p.getByRole('radio', { name: 'Delivery' }).click().catch(() => undefined);
      await addSimple(p, 'Paneer tikka');
      await p.goto(`/order-online/${s.seed.slug}/checkout`);
      await p.getByRole('heading', { name: 'Deliver to' }).scrollIntoViewIfNeeded().catch(() => undefined);
      await p.waitForTimeout(1500);
    },
  },
  {
    name: 'closed',
    url: (s) => `/order-online/${s.seed.slug}`,
    setup: (page) =>
      page.route('**/order-online/*/config', async (route) => {
        const res = await route.fetch();
        const body = await res.json();
        body.store = { isOpen: false, nextOpenAt: new Date(Date.now() + 5 * 3600_000).toISOString(), closesAt: null };
        await route.fulfill({ response: res, json: body });
      }),
  },
  { name: 'qr-menu', url: (s) => `/order/${s.seed.slug}/12` },
  { name: 'qr-not-seated', url: (s) => `/order/${s.seed.slug}/14` },
  { name: 'tracker-pending', url: (s) => `/order/track/${s.token}?placed=1` },
  { name: 'tracker-delivery', url: (s) => `/order/track/${s.deliveryToken}` },
  { name: 'not-found', url: () => `/order-online/qa-no-such-restaurant-xyz` },
];

async function placeOrders(seed: StoreSeed): Promise<{ token: string; deliveryToken: string }> {
  const place = async (body: Record<string, unknown>) => {
    const res = await fetch(`${API_URL}/api/v1/order-online/${seed.slug}/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Asha Rao',
        customerPhone: `+9198${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
        paymentMethod: 'cash',
        ...body,
      }),
    });
    const json = (await res.json()) as { trackingToken?: string };
    if (!json.trackingToken) throw new Error(`checkout failed: ${JSON.stringify(json)}`);
    return json.trackingToken;
  };
  const token = await place({
    orderType: 'takeaway',
    items: [{ menuItemId: seed.items.dosa, name: 'Masala dosa', quantity: 2, basePrice: 180 }],
  });
  // The checkout throttle allows one a 5 s.
  await new Promise((r) => setTimeout(r, 5_500));
  const deliveryToken = await place({
    orderType: 'delivery',
    deliveryAddress: '12, 100 Feet Road, Indiranagar, Bengaluru 560038',
    deliveryLocation: { lat: 12.9719, lng: 77.6412 },
    items: [{ menuItemId: seed.items.biryani, name: 'Chicken dum biryani', quantity: 1, basePrice: 360 }],
  });
  return { token, deliveryToken };
}

test('online ordering screens', async ({ browser }) => {
  test.setTimeout(2_400_000);
  mkdirSync(OUT, { recursive: true });
  const seed = await storeOwner(`shots-oo-${Date.now()}`);
  await seatTable(seed, tableAt(seed).id);
  const { token, deliveryToken } = await placeOrders(seed);
  const ctx: Ctx = { seed, token, deliveryToken };

  for (const shot of shots) {
    if (ONLY && !ONLY.includes(shot.name)) continue;
    for (const width of WIDTHS) {
      for (const theme of THEMES) {
        const context = await browser.newContext({
          viewport: { width, height: HEIGHT[width] ?? 900 },
          deviceScaleFactor: 2,
          colorScheme: theme,
          reducedMotion: 'reduce',
          ...(width < 768 && { isMobile: true, hasTouch: true }),
        });
        const page = await context.newPage();
        await routeFood(page);
        await shot.setup?.(page, ctx);
        await page.goto(shot.url(ctx));
        await page.waitForLoadState('networkidle').catch(() => undefined);
        await shot.act?.(page, width, ctx);
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${OUT}${shot.name}-${width}-${theme}.png`, fullPage: !!shot.fullPage });
        await context.close();
      }
    }
  }
});
