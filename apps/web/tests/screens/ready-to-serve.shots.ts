import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { type Owner } from '../e2e/catalog-fixtures';
import { createOrder, enableKitchen, restaurantOwner, upgradeToPro } from '../e2e/orders-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of "Ready to serve" and station routing
 * (docs/frontend/design/screens/ready-to-serve): the category form with the
 * setting and the station picker, the categories list, the item override,
 * the POS ticket with a ready line, the order page and the KDS (where the
 * ready lines are absent), and the Settings hint. 375 and 1280, light/dark.
 *
 *   SHOTS=01,04 pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts tests/screens/ready-to-serve.shots.ts
 */

const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/ready-to-serve/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 1280: 800 };

interface Ctx {
  host: Owner;
  ids: Record<'mains' | 'tea' | 'packaged' | 'paneer' | 'chai' | 'water' | 'cola', string>;
  mixedOrder: string;
  teaStation: string;
}
interface State {
  name: string;
  path: (c: Ctx) => string;
  act?: (page: Page, width: number, c: Ctx) => Promise<void>;
  fullPage?: boolean;
}

const tile = (p: Page, name: string) =>
  p.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();

async function openCategory(p: Page, name: string) {
  await p.getByRole('link', { name, exact: true }).first().click();
  await p.getByRole('dialog').waitFor();
  await p.waitForTimeout(400);
}

test('ready-to-serve screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  mkdirSync(OUT, { recursive: true });
  if (!process.env.SHOTS) {
    for (const f of readdirSync(OUT)) if (f.endsWith('.png')) rmSync(`${OUT}${f}`);
  }

  // A restaurant on Pro with the kitchen display: a main kitchen, a tea
  // counter for chai, and packaged drinks that are ready to serve.
  const host = await restaurantOwner('shots-rts', 'Chai Junction');
  await upgradeToPro(host);
  await enableKitchen(host);
  const base = `/api/v1/business/${host.business.id}`;
  type Created = { category?: { id: string }; item?: { id: string }; id?: string };
  const idOf = (r: Created, k: 'category' | 'item') => r[k]?.id ?? (r.id as string);
  const post = (path: string, body: unknown) => host.call<Created>('POST', `${base}${path}`, body);

  const mains = idOf(await post('/menu/categories', { name: 'Mains', requiresKitchen: true }), 'category');
  const tea = idOf(
    await post('/menu/categories', { name: 'Tea & coffee', requiresKitchen: true }),
    'category',
  );
  const packaged = idOf(
    await post('/menu/categories', {
      name: 'Packaged drinks',
      description: 'Bottled water, colas and juices in a can',
      requiresKitchen: false,
    }),
    'category',
  );
  const item = (name: string, price: number, categoryId: string, extra: object = {}) =>
    post('/menu/items', { name, price, categoryId, isVegetarian: true, ...extra }).then((r) =>
      idOf(r, 'item'),
    );
  const paneer = await item('Paneer tikka', 260, mains);
  await item('Dal makhani', 220, mains);
  const chai = await item('Masala chai', 40, tea);
  await item('Filter coffee', 50, tea);
  const water = await item('Water bottle', 20, packaged);
  const cola = await item('Cola (can)', 40, packaged);
  // A packaged item that still goes to the kitchen: a lassi poured to order.
  await item('Sweet lassi', 80, packaged, { requiresKitchen: true });

  await host.call('POST', `${base}/kitchen-stations`, {
    name: 'Main kitchen',
    displayColor: '#ea580c',
    categoryIds: [mains],
    sortOrder: 0,
  });
  const teaStation = await host.call<{ station: { id: string } }>('POST', `${base}/kitchen-stations`, {
    name: 'Tea counter',
    displayColor: '#0d9488',
    categoryIds: [tea],
    sortOrder: 1,
  });

  const line = (menuItemId: string, name: string, basePrice: number, quantity = 1) => ({
    menuItemId,
    name,
    basePrice,
    quantity,
  });
  const mixed = await createOrder(host, {
    orderType: 'takeaway',
    items: [
      line(paneer, 'Paneer tikka', 260),
      line(chai, 'Masala chai', 40, 2),
      line(water, 'Water bottle', 20, 2),
    ],
  });
  // Only ready-to-serve lines: ready as placed, never on the KDS.
  await createOrder(host, {
    orderType: 'takeaway',
    items: [line(water, 'Water bottle', 20), line(cola, 'Cola (can)', 40)],
  });

  const ctx: Ctx = {
    host,
    ids: { mains, tea, packaged, paneer, chai, water, cola },
    mixedOrder: mixed.id,
    teaStation: teaStation.station.id,
  };

  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, host.email);
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);

  const states: State[] = [
    {
      name: '01-category-form-ready',
      path: () => '/menu/categories',
      act: (p) => openCategory(p, 'Packaged drinks'),
    },
    {
      name: '02-category-form-station',
      path: () => '/menu/categories',
      act: async (p) => {
        await openCategory(p, 'Tea & coffee');
        await p.getByText('Kitchen station', { exact: true }).scrollIntoViewIfNeeded();
      },
    },
    { name: '03-categories-list', path: () => '/menu/categories' },
    {
      name: '04-item-override',
      path: (c) => `/menu/items/${c.ids.water}`,
      act: async (p) => {
        await p.getByText('Same as its category').first().scrollIntoViewIfNeeded();
        await p.waitForTimeout(300);
      },
    },
    {
      name: '05-pos-ticket',
      path: () => '/pos',
      act: async (p, w) => {
        await tile(p, 'Paneer tikka').click();
        await tile(p, 'Water bottle').click();
        await tile(p, 'Water bottle').click();
        await tile(p, 'Masala chai').click();
        if (w < 768) {
          await p.getByRole('button', { name: /view order|No items yet/ }).click();
          await p.getByRole('dialog', { name: 'Order' }).waitFor();
        }
        await p.locator('[data-quote-total]').filter({ visible: true }).first().waitFor();
      },
    },
    { name: '06-order-page', path: (c) => `/orders/${c.mixedOrder}` },
    { name: '07-kds-all', path: () => '/kitchen-display' },
    { name: '09-kds-tea-counter', path: (c) => `/kitchen-display?stationId=${c.teaStation}` },
    { name: '08-settings-stations', path: () => '/settings/kitchen-stations', fullPage: true },
  ];

  const only = process.env.SHOTS?.split(',');
  for (const state of states) {
    if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
    for (const width of WIDTHS) {
      for (const theme of THEMES) {
        await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
        await page.emulateMedia({ colorScheme: theme });
        for (let attempt = 0; ; attempt++) {
          try {
            await page.goto(`${host.business.base}${state.path(ctx)}`);
            await page.evaluate(() => {
              for (const k of Object.keys(localStorage)) if (k.includes('pos-')) localStorage.removeItem(k);
            });
            await page.goto(`${host.business.base}${state.path(ctx)}`);
            await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
            await settle(page);
            await state.act?.(page, width, ctx);
            break;
          } catch (error) {
            if (attempt >= 1) {
              throw new Error(`${state.name} @ ${width} ${theme}: ${String(error)}`, { cause: error });
            }
            await page.keyboard.press('Escape').catch(() => {});
            await page.waitForTimeout(4000);
          }
        }
        await page.waitForTimeout(500);
        const file = `${OUT}${state.name}-${width}-${theme}.png`;
        await page.screenshot({ path: file, fullPage: state.fullPage ?? false });
      }
    }
  }
});
