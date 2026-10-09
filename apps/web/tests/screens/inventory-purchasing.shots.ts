import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { apiSession, owner, type Owner } from '../e2e/catalog-fixtures';
import {
  inventoryFixture,
  inventoryOwner,
  member,
  type InventoryFixture,
} from '../e2e/inventory-fixtures';
import {
  createPo,
  receive,
  seedPrepRecipe,
  seedPurchasing,
  type Po,
} from '../e2e/inventory-purchasing-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';
import { proPlan } from '../e2e/team-fixtures';

/**
 * Design-review screenshots of Inventory phase C (inventory-brief §11.4:
 * inv16–inv19, plus states for the new screens as inv20f–inv20h) into
 * docs/frontend/design/screens/inventory, at 375 / 768 / 1024 / 1280,
 * light and dark.
 *
 *   SHOTS=inv17 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts inventory-purchasing.shots
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/inventory/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };

type Who = 'manager' | 'staff' | 'off' | 'empty';

interface Ctx {
  f: InventoryFixture;
  off: Owner;
  empty: Owner;
  farms: string;
  /** Partly received, with receipt history. */
  partial: Po;
  /** Sent, nothing received: the receive sheet's lines. */
  open: Po;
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

async function openReceive(p: Page) {
  const sheet = p.getByRole('dialog', { name: /^Receive PO-/ });
  for (let i = 0; i < 10; i++) {
    await p.getByRole('button', { name: 'Receive delivery' }).first().click();
    if (await sheet.isVisible().catch(() => false)) break;
    await p.waitForTimeout(500);
  }
  await sheet.waitFor();
  return sheet;
}
async function arrived(p: Page, item: string, qty: string) {
  const sheet = await openReceive(p);
  const row = sheet.getByRole('listitem').filter({ hasText: item });
  await row.getByLabel(/^Arrived/).fill(qty);
  return { sheet, row };
}

const shots: Shot[] = [
  {
    name: 'inv16a-po-list',
    path: (c) => `${inv(c)}/purchase-orders`,
    widths: [375, 768, 1280],
    as: 'manager',
    full: true,
  },
  {
    name: 'inv16b-po-new',
    path: (c) =>
      `${inv(c)}/purchase-orders/new?items=${c.f.stock.paneer},${c.f.stock.flour}&supplier=${c.farms}`,
    widths: [375, 768, 1280],
    as: 'manager',
    // The action bar is sticky: a viewport shot shows it where it sits.
    full: false,
    act: async (p) => {
      await p.getByLabel(/^Quantity of Paneer/).waitFor();
      await p.getByLabel(/^Quantity of Paneer/).fill('10');
      await p.getByLabel(/^Quantity of Flour/).fill('4');
    },
  },
  {
    name: 'inv16c-po-detail',
    path: (c) => `${inv(c)}/purchase-orders/${c.partial.id}`,
    widths: [375, 768, 1280],
    as: 'manager',
    full: true,
    act: async (p) => {
      await p.getByRole('heading', { name: 'Receipts' }).waitFor();
    },
  },
  {
    name: 'inv17a-receive-within',
    path: (c) => `${inv(c)}/purchase-orders/${c.open.id}`,
    widths: [768, 1024, 1280],
    as: 'manager',
    act: async (p) => {
      const { sheet } = await arrived(p, 'Paneer', '9.85');
      await sheet.getByText(/line will close/).waitFor();
    },
  },
  {
    name: 'inv17b-receive-short',
    path: (c) => `${inv(c)}/purchase-orders/${c.open.id}`,
    widths: [768, 1024, 1280],
    as: 'manager',
    act: async (p) => {
      const { row } = await arrived(p, 'Paneer', '9.7');
      await row.getByRole('radio', { name: 'Close short' }).click();
    },
  },
  {
    name: 'inv17c-receive-over',
    path: (c) => `${inv(c)}/purchase-orders/${c.open.id}`,
    widths: [768, 1024, 1280],
    as: 'manager',
    act: async (p) => {
      const { row } = await arrived(p, 'Mozzarella', '5.2');
      await row.getByText(/accept with a/).waitFor();
    },
  },
  {
    name: 'inv17d-receive-refused',
    path: (c) => `${inv(c)}/purchase-orders/${c.open.id}`,
    widths: [768, 1024, 1280],
    as: 'manager',
    act: async (p) => {
      const { row } = await arrived(p, 'Milk', '13.4');
      await row.getByText(/Raise the PO quantity first/).waitFor();
    },
  },
  {
    name: 'inv18a-suppliers',
    path: (c) => `${inv(c)}/suppliers`,
    widths: [375, 1280],
    as: 'manager',
    full: true,
  },
  {
    name: 'inv18b-supplier-sheet',
    path: (c) => `${inv(c)}/suppliers?supplier=${c.farms}`,
    widths: [375, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('dialog', { name: 'Fresh Farms Dairy' }).waitFor();
    },
  },
  {
    name: 'inv19a-prep',
    path: (c) => `${inv(c)}/prep`,
    widths: [375, 768, 1280],
    as: 'manager',
    full: true,
  },
  {
    name: 'inv19b-produce-yield-note',
    path: (c) => `${inv(c)}/prep`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      const d = p.getByRole('dialog', { name: 'Produce Makhani gravy' });
      for (let i = 0; i < 10; i++) {
        await p.getByRole('button', { name: 'Produce' }).first().click();
        if (await d.isVisible().catch(() => false)) break;
        await p.waitForTimeout(500);
      }
      await d.getByText('Takes from stock').waitFor();
      await d.getByLabel('Actual yield').fill('4.7');
      await d.getByLabel(/^Note/).fill('Reduced longer');
    },
  },
  {
    name: 'inv20f-po-empty',
    path: (c) => `${c.empty.business.base}/inventory/purchase-orders`,
    widths: [375, 1280],
    as: 'empty',
  },
  {
    name: 'inv20g-po-staff',
    path: (c) => `${inv(c)}/purchase-orders/${c.partial.id}`,
    widths: [375, 1280],
    as: 'staff',
    full: true,
  },
  {
    name: 'inv20h-po-feature-off',
    path: (c) => `${c.off.business.base}/inventory/purchase-orders`,
    widths: [375, 1280],
    as: 'off',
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

async function seed(): Promise<{ ctx: Ctx; emails: Record<Who, string> }> {
  const f = await inventoryFixture('shots-po', 'Masala Junction');
  await proPlan(f.host);
  const mgr = await member(f.host, 'shots-po-mgr', 'manager');
  const staff = await member(f.host, 'shots-po-staff', 'staff');
  const biz = f.host.business.id;
  const { farms, mill, sent } = await seedPurchasing(f.host, f.stock);
  await seedPrepRecipe(f.host, f.stock);
  await f.host.call('POST', `/api/v1/business/${biz}/inventory`, {
    name: 'Pizza dough',
    category: 'other',
    kind: 'prep',
    displayUnit: 'kg',
    unitCost: 60,
    parLevel: 3,
    openingStock: { qty: 1.5, unit: 'kg' },
  });
  // The partly received PO: paneer within, mozzarella short and open; milk waits.
  const line = (po: Po, item: string) => po.lines.find((l) => l.inventoryItemId === item)!.id;
  await receive(
    f.host.call,
    biz,
    sent.id,
    [
      { purchaseOrderItemId: line(sent, f.stock.paneer), receivedQuantity: 9.85 },
      { purchaseOrderItemId: line(sent, f.stock.mozzarella), receivedQuantity: 4 },
    ],
    { note: 'Invoice 4471, van 2' },
  );
  const mgrCall = await apiSession(mgr.email);
  await receive(mgrCall, biz, sent.id, [
    { purchaseOrderItemId: line(sent, f.stock.milk), receivedQuantity: 6 },
  ]);
  // More history for the list: a received order and a cancelled one.
  const done = await createPo(f.host.call, biz, {
    supplierId: mill.id,
    status: 'sent',
    items: [{ inventoryItemId: f.stock.flour, quantity: 2, unit: 'Bag', unitPrice: 950 }],
  });
  await receive(f.host.call, biz, done.id, [
    { purchaseOrderItemId: done.lines[0]!.id, receivedQuantity: 2 },
  ]);
  const dropped = await createPo(f.host.call, biz, {
    supplierId: farms.id,
    items: [{ inventoryItemId: f.stock.milk, quantity: 6, unit: 'l', unitPrice: 64 }],
  });
  await f.host.call('PATCH', `/api/v1/business/${biz}/purchase-orders/${dropped.id}/cancel`);
  // The receive sheet's PO: four lines, nothing in yet.
  const open = await createPo(f.host.call, biz, {
    supplierId: farms.id,
    status: 'sent',
    items: [
      { inventoryItemId: f.stock.paneer, quantity: 10, unit: 'kg', unitPrice: 380 },
      { inventoryItemId: f.stock.mozzarella, quantity: 5, unit: 'kg', unitPrice: 520 },
      { inventoryItemId: f.stock.milk, quantity: 12, unit: 'l', unitPrice: 64 },
      { inventoryItemId: f.stock.coke, quantity: 2, unit: 'Case', unitPrice: 672 },
    ],
  });
  // A batch in the prep history (6 % short, with its note).
  await f.host.call('POST', `/api/v1/business/${biz}/inventory/${f.stock.gravy}/produce`, {
    batches: 1,
    actualYield: 4.7,
    actualYieldUnit: 'l',
    note: 'Reduced longer',
  });
  const partial = (
    await f.host.call<{ purchaseOrder: Po }>(
      'GET',
      `/api/v1/business/${biz}/purchase-orders/${sent.id}`,
    )
  ).purchaseOrder;
  const off = await owner('shots-po-off', 'Chai Point Indiranagar');
  const empty = await inventoryOwner('shots-po-empty', 'Dosa Corner');
  return {
    ctx: { f, off, empty, farms: farms.id, partial, open },
    emails: { manager: mgr.email, staff: staff.email, off: off.email, empty: empty.email },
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

test('inventory purchasing screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only)
    for (const f of readdirSync(ROOT))
      if (/^(inv1[6-9]|inv20[fgh])/.test(f) && f.endsWith('.png')) rmSync(`${ROOT}${f}`);
  const { ctx, emails } = await seed();
  for (const who of ['manager', 'staff', 'off', 'empty'] as const) {
    const list = shots.filter(
      (s) => s.as === who && (!only || only.some((o) => s.name.startsWith(o))),
    );
    if (list.length === 0) continue;
    await shoot(browser, list, ctx, emails[who]);
  }
});
