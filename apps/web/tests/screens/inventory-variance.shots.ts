import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { apiSession } from '../e2e/catalog-fixtures';
import {
  inventoryFixture,
  member,
  sellOnPos,
  type InventoryFixture,
} from '../e2e/inventory-fixtures';
import {
  enterLines,
  logWaste,
  postCount,
  startCount,
  type CountDetail,
} from '../e2e/inventory-variance-fixtures';
import { allItems, orderStatus, orderTotal, payCash } from '../e2e/orders-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';
import { proPlan } from '../e2e/team-fixtures';

/**
 * Design-review screenshots of Inventory phase B (inventory-brief §11.4:
 * inv11–inv15, plus Settings → Inventory with the count fields and the
 * refund dialog's Return to stock) into docs/frontend/design/screens/
 * inventory, at 375 / 768 / 1024 / 1280, light and dark.
 *
 *   SHOTS=inv13 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts inventory-variance.shots
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/inventory/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };
const ALL = [375, 768, 1024, 1280];

type Who = 'owner' | 'manager' | 'staff';

interface Ctx {
  f: InventoryFixture;
  entering: CountDetail;
  review: CountDetail;
  orderId: string;
}

interface Shot {
  name: string;
  path: (ctx: Ctx) => string;
  widths: readonly number[];
  as: Who;
  act?: (page: Page, ctx: Ctx) => Promise<void>;
  full?: boolean;
}

const inv = (c: Ctx) => `${c.f.host.business.base}/inventory`;

const shots: Shot[] = [
  {
    name: 'inv11a-counts',
    path: (c) => `${inv(c)}/counts`,
    widths: [375, 1024, 1280],
    as: 'manager',
    full: true,
  },
  {
    name: 'inv11b-start-count',
    path: (c) => `${inv(c)}/counts`,
    widths: [375, 1024, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('button', { name: 'Start count' }).last().click();
      const d = p.getByRole('dialog', { name: 'Start a count' });
      await d.waitFor();
      await d.getByText('Cycle', { exact: true }).click();
      await d.getByText('Dairy', { exact: true }).click();
      await d.getByText('Vegetables', { exact: true }).click();
    },
  },
  {
    name: 'inv12-count-entry-blind',
    path: (c) => `${inv(c)}/counts/${c.entering.id}`,
    widths: [768, 1024],
    as: 'staff',
    full: true,
    act: async (p) => {
      await p
        .getByText(/counted/)
        .first()
        .waitFor();
    },
  },
  {
    name: 'inv13a-count-review',
    path: (c) => `${inv(c)}/counts/${c.review.id}?step=review`,
    widths: ALL,
    as: 'manager',
    full: true,
    act: async (p) => {
      await p.getByRole('heading', { name: /Outside tolerance/ }).waitFor();
      await p.getByRole('button', { name: /absorbed/ }).click();
    },
  },
  {
    name: 'inv13b-count-post-confirm',
    path: (c) => `${inv(c)}/counts/${c.review.id}?step=review`,
    widths: [375, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('heading', { name: /Outside tolerance/ }).waitFor();
      for (const pick of await p.getByRole('button', { name: /^Reason/ }).all()) {
        await pick.click();
        await p.getByRole('option', { name: 'Not logged as waste' }).click();
      }
      await p.getByRole('button', { name: 'Post count' }).click();
      await p.getByRole('alertdialog').or(p.getByRole('dialog')).first().waitFor();
    },
  },
  {
    name: 'inv14-variance',
    path: (c) => `${inv(c)}/variance`,
    widths: ALL,
    as: 'manager',
    full: true,
    act: async (p) => {
      await p.getByRole('heading', { name: 'By category' }).waitFor();
    },
  },
  {
    name: 'inv15a-wastage',
    path: (c) => `${inv(c)}/wastage`,
    widths: [375, 1024, 1280],
    as: 'manager',
    full: true,
  },
  {
    name: 'inv15b-log-waste',
    path: (c) => `${inv(c)}/wastage`,
    widths: [375, 1024, 1280],
    as: 'staff',
    act: async (p) => {
      await p.getByRole('button', { name: 'Log waste' }).last().click();
      await p.getByRole('dialog', { name: 'Log waste' }).waitFor();
    },
  },
  {
    name: 'inv-settings-counts',
    path: (c) => `${c.f.host.business.base}/settings/inventory#counts`,
    widths: [375, 768, 1280],
    as: 'owner',
    full: true,
  },
  {
    name: 'inv21-refund-restock',
    path: (c) => `${c.f.host.business.base}/orders/${c.orderId}`,
    widths: [768, 1280],
    as: 'owner',
    act: async (p) => {
      await p.getByText('Paid in full').waitFor();
      await p.getByRole('button', { name: /^More for the Cash payment/ }).click();
      await p.getByRole('menuitem', { name: 'Refund' }).click();
      await p.getByRole('dialog').getByText('Return to stock').waitFor();
    },
  },
];

async function login(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, email);
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);
}

async function seed(): Promise<{ ctx: Ctx; emails: Record<Who, string> }> {
  const f = await inventoryFixture('shots-var', 'Masala Junction');
  await proPlan(f.host);
  const mgr = await member(f.host, 'shots-var-mgr', 'manager');
  const staff = await member(f.host, 'shots-var-staff', 'staff');
  const biz = f.host.business.id;
  const mgrCall = await apiSession(mgr.email);
  const staffCall = await apiSession(staff.email);

  // Opening count: everything as the records say.
  const opening = await startCount(f.host.call, biz, { type: 'full', blind: false });
  await enterLines(
    mgrCall,
    biz,
    opening.id,
    opening.lines
      .filter((l) => l.expectedBase && Number(l.expectedBase) >= 0)
      .map((l) => ({
        inventoryItemId: l.inventoryItemId,
        entry: [
          {
            unit: l.baseUnit === 'g' ? 'g' : l.baseUnit === 'ml' ? 'ml' : 'piece',
            qty: Number(l.expectedBase),
          },
        ],
      })),
  );
  await postCount(f.host.call, biz, opening.id);

  // Service: sales, waste.
  await sellOnPos(f.host, [
    { menuItemId: f.menu.tikka, name: 'Paneer Tikka', quantity: 20, basePrice: 299 },
    { menuItemId: f.menu.salad, name: 'Kachumber salad', quantity: 30, basePrice: 149 },
    { menuItemId: f.menu.cokeItem, name: 'Coke (can)', quantity: 6, basePrice: 60 },
    { menuItemId: f.menu.pizza, name: 'Margherita', quantity: 4, basePrice: 399 },
    { menuItemId: f.menu.water, name: 'Mineral water', quantity: 5, basePrice: 20 },
  ]);
  await logWaste(f.host.call, biz, f.stock.onion, 300, 'g', 'spoiled');
  await logWaste(staffCall, biz, f.stock.mozzarella, 80, 'g', 'burnt_remade');
  await logWaste(staffCall, biz, f.stock.milk, 250, 'ml', 'expired');

  // A posted count with variances (the variance report's window).
  const weekly = await startCount(f.host.call, biz, {
    type: 'spot',
    scope: { itemIds: [f.stock.paneer, f.stock.onion, f.stock.coke, f.stock.mozzarella] },
  });
  await enterLines(staffCall, biz, weekly.id, [
    { inventoryItemId: f.stock.paneer, entry: [{ unit: 'kg', qty: 2.21 }] },
    { inventoryItemId: f.stock.onion, entry: [{ unit: 'kg', qty: 2.62 }] },
    {
      inventoryItemId: f.stock.coke,
      entry: [
        { unit: 'Case', qty: 1 },
        { unit: 'piece', qty: 16 },
      ],
    },
    { inventoryItemId: f.stock.mozzarella, entry: [{ unit: 'g', qty: 760 }] },
  ]);
  await postCount(mgrCall, biz, weekly.id, [
    { inventoryItemId: f.stock.paneer, reasonCode: 'over_portioning' },
    { inventoryItemId: f.stock.onion, reasonCode: 'spillage' },
    { inventoryItemId: f.stock.coke, reasonCode: 'not_logged_waste' },
    { inventoryItemId: f.stock.mozzarella, reasonCode: 'spillage' },
  ]);

  // A count for review: entered by staff, waiting for a manager.
  const review = await startCount(f.host.call, biz, { type: 'full' });
  await enterLines(staffCall, biz, review.id, [
    { inventoryItemId: f.stock.paneer, entry: [{ unit: 'kg', qty: 2.0 }] },
    { inventoryItemId: f.stock.onion, entry: [{ unit: 'kg', qty: 2.6 }] },
    {
      inventoryItemId: f.stock.coke,
      entry: [
        { unit: 'Case', qty: 1 },
        { unit: 'piece', qty: 14 },
      ],
    },
    {
      inventoryItemId: f.stock.flour,
      entry: [
        { unit: 'Bag', qty: 1 },
        { unit: 'kg', qty: 24 },
      ],
    },
    { inventoryItemId: f.stock.milk, entry: [{ unit: 'l', qty: 2.2 }] },
  ]);
  await staffCall('POST', `/api/v1/business/${biz}/inventory/counts/${review.id}/submit`);

  // A blind count staff are entering now.
  const entering = await startCount(f.host.call, biz, {
    type: 'cycle',
    scope: { categories: ['dairy', 'beverages', 'raw_materials'] },
  });
  await enterLines(staffCall, biz, entering.id, [
    {
      inventoryItemId: f.stock.coke,
      entry: [
        { unit: 'Case', qty: 1 },
        { unit: 'piece', qty: 14 },
      ],
    },
    { inventoryItemId: f.stock.milk, entry: [{ unit: 'l', qty: 2.2 }] },
  ]);

  // A paid order with a stock item, for the refund dialog.
  const drinks = await sellOnPos(f.host, [
    { menuItemId: f.menu.cokeItem, name: 'Coke (can)', quantity: 3, basePrice: 60 },
    { menuItemId: f.menu.pizza, name: 'Margherita', quantity: 1, basePrice: 399 },
  ]);
  await allItems(f.host, drinks as never, 'ready');
  await orderStatus(f.host, drinks.id, 'completed');
  await payCash(f.host, drinks.id, await orderTotal(f.host, drinks.id));

  return {
    ctx: { f, entering, review, orderId: drinks.id },
    emails: { owner: f.host.email, manager: mgr.email, staff: staff.email },
  };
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

test('inventory variance screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only)
    for (const f of readdirSync(ROOT))
      if (/^(inv1[1-5]|inv21|inv-settings-counts)/.test(f) && f.endsWith('.png'))
        rmSync(`${ROOT}${f}`);
  const { ctx, emails } = await seed();
  for (const who of ['manager', 'staff', 'owner'] as const) {
    const list = shots.filter(
      (s) => s.as === who && (!only || only.some((o) => s.name.startsWith(o))),
    );
    if (list.length === 0) continue;
    await shoot(browser, list, ctx, emails[who]);
  }
});
