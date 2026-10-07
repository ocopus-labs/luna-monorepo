import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { type Owner } from '../e2e/catalog-fixtures';
import {
  allItems,
  armGatewayAttempt,
  createOrder,
  orderStatus,
  orderTotal,
  restaurantOwner,
  seedOrdersScenario,
  type OrdersScenario,
} from '../e2e/orders-fixtures';
import { seedPosMenu } from '../e2e/pos-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of Orders, the KDS and the hall board
 * (docs/frontend/design/screens/orders, …/kds): each state of
 * orders-kds-brief that the local API can produce, at 1280 and 375 (the KDS
 * and hall board also at 1920 × 1080), light and dark.
 *
 *   SHOTS=o01,k01 WIDTHS=1280 THEMES=dark pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts orders
 */

const ROOT = fileURLToPath(new URL('../../../../docs/frontend/design/screens/', import.meta.url));
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 1280, 1920]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800, 1920: 1080 };

interface State {
  name: string;
  dir: 'orders' | 'kds';
  /** Path under the business, e.g. `/orders/pending`; null skips the state (missing seed data). */
  path: (s: OrdersScenario) => string | null;
  host?: 'main' | 'nokds';
  widths: readonly number[];
  setup?: (page: Page) => Promise<unknown>;
  act?: (page: Page, width: number) => Promise<void>;
  /** The KDS and the hall board pick their own theme; render each once per THEMES pass only for light/dark prefs. */
  kdsTheme?: boolean;
}

test('orders screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  for (const dir of ['orders', 'kds'] as const) {
    mkdirSync(`${ROOT}${dir}/`, { recursive: true });
    if (!only) for (const f of readdirSync(`${ROOT}${dir}/`)) if (f.endsWith('.png')) rmSync(`${ROOT}${dir}/${f}`);
  }

  const main = await restaurantOwner('shots-orders', 'Masala Junction');
  const s = await seedOrdersScenario(main);
  const nokds = await restaurantOwner('shots-orders-nokds', 'Masala Junction HSR');
  await seedPosMenu(nokds);
  const hosts: Record<'main' | 'nokds', Owner> = { main, nokds };
  const chaiLine = { menuItemId: s.menu.chai, name: 'Masala chai', quantity: 2, basePrice: 40 };
  const guarded = await createOrder(main, { orderType: 'takeaway', items: [chaiLine, { ...chaiLine, menuItemId: s.menu.paneer, name: 'Paneer tikka', quantity: 1, basePrice: 260 }] });
  await armGatewayAttempt(main, guarded.id, await orderTotal(main, guarded.id));
  // Each panel shot needs an unguarded order that a charge then guards.
  let guardedLater = await createOrder(main, { orderType: 'takeaway', items: [chaiLine] });
  let guardedLaterTotal = await orderTotal(main, guardedLater.id);
  const justCompleted = async () => {
    const o = await createOrder(main, { orderType: 'takeaway', items: [chaiLine] });
    await allItems(main, o, 'ready');
    await orderStatus(main, o.id, 'completed');
  };
  let longMade = false;
  const longTicket = async () => {
    if (longMade) return;
    longMade = true;
    const lines = ['Masala chai', 'Lime soda', 'Paneer tikka'];
    const ids = [s.menu.chai, s.menu.soda, s.menu.paneer];
    const prices = [40, 90, 260];
    await createOrder(main, {
      orderType: 'takeaway',
      items: Array.from({ length: 13 }, (_, i) => ({
        menuItemId: ids[i % 3]!,
        name: lines[i % 3]!,
        quantity: 1 + (i % 2),
        basePrice: prices[i % 3]!,
        modifiers: { specialInstructions: `Seat ${i + 1}` },
      })),
    });
  };
  const nextGuarded = async () => {
    guardedLater = await createOrder(main, { orderType: 'takeaway', items: [chaiLine] });
    guardedLaterTotal = await orderTotal(main, guardedLater.id);
  };

  const pages = new Map<string, Page>();
  async function as(who: 'main' | 'nokds'): Promise<Page> {
    let page = pages.get(who);
    if (!page) {
      const context = await browser.newContext({ reducedMotion: 'reduce' });
      page = await context.newPage();
      page.setDefaultTimeout(30_000);
      for (let attempt = 0; ; attempt++) {
        try {
          await signIn(page, hosts[who].email);
          break;
        } catch (error) {
          if (attempt >= 4) throw error;
          await page.waitForTimeout(20_000);
        }
      }
      await passConsent(page);
      pages.set(who, page);
    }
    return page;
  }

  const D = [375, 1280];
  const K = [375, 1280, 1920];
  const states: State[] = [
    { name: 'o01-overview', dir: 'orders', path: () => '/orders', widths: D },
    { name: 'o02-open', dir: 'orders', path: () => '/orders/pending', widths: D },
    {
      name: 'o03-open-by-table',
      dir: 'orders',
      path: () => '/orders/pending',
      widths: [1280],
      act: async (p) => {
        await p.getByRole('radio', { name: 'By table' }).click();
      },
    },
    { name: 'o04-approval', dir: 'orders', path: () => '/orders/pending-approval', widths: D },
    {
      name: 'o05-history',
      dir: 'orders',
      path: () => '/orders/history',
      widths: D,
      act: async (p, w) => {
        if (w >= 640) await p.getByRole('button', { name: /^Expand Order/ }).first().click();
      },
    },
    { name: 'o06-completed', dir: 'orders', path: () => '/orders/completed', widths: D },
    { name: 'o07-detail-kitchen', dir: 'orders', path: (x) => `/orders/${x.dineIn.id}`, widths: D },
    {
      name: 'o08-detail-line-selected',
      dir: 'orders',
      path: (x) => `/orders/${x.dineIn.id}`,
      widths: [1280],
      act: async (p) => {
        await p.getByRole('button', { name: /Paneer tikka/ }).first().click();
      },
    },
    { name: 'o09-detail-self-report', dir: 'orders', path: (x) => (x.reported ? `/orders/${x.reported.id}` : null), widths: D },
    { name: 'o10-detail-refunded', dir: 'orders', path: (x) => `/orders/${x.completed.id}`, widths: D },
    {
      name: 'o11-refund-dialog',
      dir: 'orders',
      path: (x) => `/orders/${x.completed.id}`,
      widths: D,
      act: async (p) => {
        await p.getByRole('button', { name: /^More for the Cash payment/ }).click();
        await p.getByRole('menuitem', { name: 'Refund' }).click();
        await p.getByRole('dialog').waitFor();
      },
    },
    {
      name: 'o12-take-payment',
      dir: 'orders',
      path: (x) => `/orders/${x.takeaway.id}?pay=1`,
      widths: D,
      act: async (p) => {
        await p.getByRole('dialog').waitFor();
      },
    },
    {
      name: 'o13-overview-loading',
      dir: 'orders',
      path: () => '/orders',
      widths: [1280],
      setup: (p) => p.route('**/orders/active**', () => new Promise(() => {})),
    },
    {
      name: 'o14-open-error',
      dir: 'orders',
      path: () => '/orders/pending',
      widths: [1280],
      setup: (p) => p.route('**/orders/active**', (r) => r.fulfill({ status: 500, body: '{"message":"Server error"}' })),
    },
    { name: 'o15-kitchen-off', dir: 'orders', host: 'nokds', path: () => '/orders', widths: [1280] },
    // ORD-FR-78: the peek beside Open orders at 1280.
    {
      name: 'o19-open-peek',
      dir: 'orders',
      path: () => '/orders/pending',
      widths: [1280],
      act: async (p) => {
        await p.getByRole('table', { name: 'Open orders' }).locator('a[data-row-primary]').first().click();
        await p.getByRole('dialog').waitFor();
      },
    },
    // ORD-FR-68: receipt send from the order page.
    {
      name: 'o20-detail-receipt-send',
      dir: 'orders',
      path: (x) => `/orders/${x.completed.id}`,
      widths: D,
      act: async (p) => {
        const receipt = p.getByRole('region', { name: 'Receipt' });
        await receipt.getByRole('button', { name: 'Email' }).click();
        await receipt.getByLabel('Email address').fill('guest@example.test');
        await receipt.scrollIntoViewIfNeeded();
      },
    },
    // BE-POS-06: a card charge that may have gone through guards the order.
    { name: 'o16-detail-gateway-guard', dir: 'orders', path: () => `/orders/${guarded.id}`, widths: D },
    {
      name: 'o17-clear-guard-dialog',
      dir: 'orders',
      path: () => `/orders/${guarded.id}`,
      widths: D,
      act: async (p) => {
        await p.getByRole('button', { name: 'Clear payment guard' }).click();
        await p.getByRole('alertdialog').getByRole('button', { name: /^Not charged in/ }).click();
      },
    },
    {
      name: 'o18-payment-panel-guard',
      dir: 'orders',
      path: () => `/orders/${guardedLater.id}?pay=1`,
      widths: D,
      // A fresh unguarded order per shot (and per retry); a charge then
      // starts on "another device" while the panel is open.
      setup: () => nextGuarded(),
      act: async (p) => {
        await p.getByRole('dialog').waitFor();
        await armGatewayAttempt(main, guardedLater.id, guardedLaterTotal);
        await p.getByRole('button', { name: /^Record .* cash$/ }).click();
        await p.getByText("Don't charge the customer again").last().waitFor();
      },
    },
    {
      name: 'k06-plan-required',
      dir: 'kds',
      path: () => '/kitchen-display/orders',
      widths: [1280],
      kdsTheme: true,
      setup: (p) =>
        p.route('**/kitchen-stations', (r) =>
          r.fulfill({
            status: 403,
            contentType: 'application/json',
            body: JSON.stringify({ statusCode: 403, code: 'PLAN_FEATURE_REQUIRED', message: 'Not on the plan', details: { feature: 'kitchenDisplay' } }),
          }),
        ),
    },
    { name: 'k01-queue', dir: 'kds', path: () => '/kitchen-display/orders', widths: K, kdsTheme: true },
    {
      name: 'k02-all-day',
      dir: 'kds',
      path: () => '/kitchen-display/orders',
      widths: [1280, 1920],
      kdsTheme: true,
      setup: (p) => p.evaluate(() => localStorage.setItem('device:kds-all-day', JSON.stringify({ v: true, at: Date.now() }))),
    },
    {
      name: 'k03-completing',
      dir: 'kds',
      path: () => '/kitchen-display/orders',
      widths: [1280],
      kdsTheme: true,
      act: async (p) => {
        await p.getByRole('button', { name: 'Complete' }).first().click();
      },
    },
    {
      name: 'k04-item-menu',
      dir: 'kds',
      path: () => '/kitchen-display/orders',
      widths: [1280],
      kdsTheme: true,
      act: async (p) => {
        await p.getByRole('button', { name: /^More for Paneer tikka/ }).first().click();
        await p.getByRole('dialog').waitFor();
      },
    },
    {
      name: 'k05-hall-board',
      dir: 'kds',
      path: () => '/kitchen-display/status',
      widths: [1280, 1920],
      kdsTheme: true,
      // A pickup within the last half hour for the Picked up column.
      setup: () => justCompleted(),
    },
    // BE-ORD-08: Recall in Recently done.
    {
      name: 'k07-recently-done-recall',
      dir: 'kds',
      path: () => '/kitchen-display/orders',
      widths: [1280],
      kdsTheme: true,
      setup: () => justCompleted(),
      act: async (p) => {
        await p.getByRole('button', { name: 'Recent' }).click();
        await p.getByRole('dialog', { name: 'Recently done' }).waitFor();
      },
    },
    // A long ticket continues in the next block.
    {
      name: 'k08-ticket-continued',
      dir: 'kds',
      path: () => '/kitchen-display/orders',
      widths: [1920],
      kdsTheme: true,
      setup: () => longTicket(),
    },
  ];

  for (const state of states) {
    if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
    const who = state.host ?? 'main';
    if (state.path(s) === null) continue;
    const page = await as(who);
    const host = hosts[who];
    for (const width of state.widths) {
      if (!WIDTHS.includes(width)) continue;
      for (const theme of THEMES) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
        await page.emulateMedia({ colorScheme: theme });
        for (let attempt = 0; ; attempt++) {
          try {
            await page.goto(`${host.business.base}/dashboard`);
            await page.evaluate((t) => {
              for (const k of Object.keys(localStorage)) if (k.includes('kds-') || k.includes('hall-')) localStorage.removeItem(k);
              if (t === 'light') {
                localStorage.setItem('device:kds-theme', JSON.stringify({ v: 'light', at: Date.now() }));
                localStorage.setItem('device:hall-theme', JSON.stringify({ v: 'light', at: Date.now() }));
              }
            }, state.kdsTheme ? theme : 'dark');
            await state.setup?.(page);
            await page.goto(`${host.business.base}${state.path(s)}`);
            await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
            await settle(page);
            await state.act?.(page, width);
            break;
          } catch (error) {
            if (attempt >= 1) throw new Error(`${state.name} @ ${width} ${theme}: ${String(error)}`, { cause: error });
            await page.keyboard.press('Escape').catch(() => {});
            await page.waitForTimeout(4000);
          }
        }
        await page.waitForTimeout(600);
        await page.screenshot({ path: `${ROOT}${state.dir}/${state.name}-${width}-${theme}.png` });
      }
    }
  }
});
