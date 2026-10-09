import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { owner, type Owner } from '../e2e/catalog-fixtures';
import {
  inventoryFixture,
  inventoryOwner,
  member,
  sellOnPos,
  setOnHand,
  type InventoryFixture,
} from '../e2e/inventory-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';
import { proPlan } from '../e2e/team-fixtures';

/**
 * Design-review screenshots of Inventory phase A, the stock screens
 * (inventory-brief §11.4: inv01–inv05, inv20, plus Settings → Inventory) into
 * docs/frontend/design/screens/inventory, at 375 / 768 / 1024 / 1280, light
 * and dark.
 *
 *   SHOTS=inv01,inv05 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts inventory.shots
 */

const ROOT = fileURLToPath(new URL('../../../../docs/frontend/design/screens/inventory/', import.meta.url));
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };
const ALL = [375, 768, 1024, 1280];

type Who = 'owner' | 'manager' | 'staff' | 'off' | 'empty';

interface Ctx {
  f: InventoryFixture;
  off: Owner;
  empty: Owner;
}

interface Shot {
  name: string;
  path: (ctx: Ctx) => string;
  widths: readonly number[];
  as: Who;
  act?: (page: Page, ctx: Ctx) => Promise<void>;
  full?: boolean;
}

const base = (c: Ctx) => `${c.f.host.business.base}/inventory`;
const sheet = (p: Page, name: string) => p.getByRole('dialog', { name });
const openDialog = async (p: Page, item: string, button: string, dialog: string) => {
  const s = sheet(p, item);
  await s.waitFor();
  await s.getByRole('button', { name: button }).click();
  const d = p.getByRole('dialog', { name: dialog });
  await d.waitFor();
  return d;
};
const pickReason = async (p: Page, d: ReturnType<Page['getByRole']>, reason: string) => {
  await d.getByRole('button', { name: /^Reason/ }).click();
  await p.getByRole('option', { name: reason }).click();
};

const shots: Shot[] = [
  { name: 'inv01-stock-manager', path: base, widths: ALL, as: 'manager', full: true },
  { name: 'inv02-stock-staff', path: base, widths: [375, 1024], as: 'staff', full: true },
  {
    name: 'inv03-item-sheet',
    path: (c) => `${base(c)}?item=${c.f.stock.paneer}`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      await sheet(p, 'Paneer').getByText('Movements').waitFor();
      await sheet(p, 'Paneer').getByRole('link', { name: /Sale · Order/ }).first().waitFor();
    },
  },
  {
    name: 'inv04a-item-form-new',
    path: (c) => `${base(c)}?new=1`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      const d = p.getByRole('dialog', { name: 'New stock item' });
      await d.getByRole('textbox', { name: /^Name/ }).first().fill('Basmati rice');
      await d.getByRole('button', { name: 'Add a unit' }).click();
      await d.getByPlaceholder('Bag').fill('Sack');
      await d.getByLabel('Holds').fill('25');
      await d.getByLabel('Opening stock').fill('2');
    },
  },
  {
    name: 'inv04b-item-form-family-locked',
    path: (c) => `${base(c)}?item=${c.f.stock.paneer}`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      await sheet(p, 'Paneer').getByRole('button', { name: 'Edit' }).click();
      const e = p.getByRole('dialog', { name: 'Edit Paneer' });
      await e.getByLabel('Unit', { exact: true }).click();
      await p.getByRole('option', { name: /^L/ }).click();
      await e.getByRole('button', { name: 'Save' }).click();
      await e.getByText(/can't switch to volume/).waitFor();
      await e.getByText(/can't switch to volume/).scrollIntoViewIfNeeded();
    },
  },
  {
    name: 'inv05a-add-stock',
    path: (c) => `${base(c)}?item=${c.f.stock.mozzarella}`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      const d = await openDialog(p, 'Mozzarella', 'Add stock', 'Add stock');
      await d.getByRole('textbox', { name: /^Quantity/ }).fill('2');
    },
  },
  {
    name: 'inv05b-waste-refused',
    path: (c) => `${base(c)}?item=${c.f.stock.mozzarella}`,
    widths: [375, 768, 1280],
    as: 'staff',
    act: async (p) => {
      const d = await openDialog(p, 'Mozzarella', 'Log waste', 'Log waste');
      await d.getByRole('textbox', { name: /^Thrown away/ }).fill('9');
      await pickReason(p, d, 'Spoiled');
      await d.getByRole('button', { name: 'Log waste' }).click();
      await d.getByText(/Count it first/).waitFor();
    },
  },
  {
    name: 'inv05c-adjust',
    path: (c) => `${base(c)}?item=${c.f.stock.flour}`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      const d = await openDialog(p, 'Flour (maida)', 'Adjust', 'Adjust on hand');
      await d.getByRole('textbox', { name: /^Set on hand to/ }).fill('47.8');
      await pickReason(p, d, 'Count correction');
    },
  },
  {
    name: 'inv20a-loading',
    path: base,
    widths: [375, 1280],
    as: 'manager',
    act: async (p) => {
      await p.route('**/api/v1/business/*/inventory**', () => {});
      await p.reload();
      await p.waitForTimeout(800);
    },
  },
  {
    name: 'inv20b-error',
    path: base,
    widths: [375, 1280],
    as: 'manager',
    act: async (p) => {
      await p.route('**/api/v1/business/*/inventory?**', (r) =>
        r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ statusCode: 500, message: ['Internal server error'] }) }),
      );
      await p.reload();
      await p.getByText('Couldn’t load stock').waitFor({ timeout: 30_000 });
    },
  },
  { name: 'inv20c-feature-off', path: (c) => `${c.off.business.base}/inventory`, widths: [375, 1280], as: 'off' },
  { name: 'inv20d-empty', path: (c) => `${c.empty.business.base}/inventory`, widths: [375, 1280], as: 'empty' },
  {
    name: 'inv20e-no-match',
    path: (c) => `${base(c)}?q=saffron`,
    widths: [375, 1280],
    as: 'manager',
  },
  {
    name: 'inv-settings',
    path: (c) => `${c.f.host.business.base}/settings/inventory`,
    widths: [375, 768, 1280],
    as: 'owner',
    full: true,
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
  const f = await inventoryFixture('shots-inv', 'Masala Junction');
  await proPlan(f.host);
  const mgr = await member(f.host, 'shots-inv-mgr', 'manager');
  const staff = await member(f.host, 'shots-inv-staff', 'staff');
  await setOnHand(f.host, f.stock.mozzarella, 1.5, 'kg');
  await setOnHand(f.host, f.stock.milk, 0, 'l');
  await sellOnPos(f.host, [
    { menuItemId: f.menu.tikka, name: 'Paneer Tikka', quantity: 45, basePrice: 299, stockOverride: true },
  ]);
  await sellOnPos(f.host, [
    { menuItemId: f.menu.pizza, name: 'Margherita', quantity: 4, basePrice: 399 },
    { menuItemId: f.menu.salad, name: 'Kachumber salad', quantity: 6, basePrice: 149 },
    { menuItemId: f.menu.cokeItem, name: 'Coke (can)', quantity: 9, basePrice: 60 },
  ]);
  const off = await owner('shots-inv-off', 'Chai Point Indiranagar');
  const empty = await inventoryOwner('shots-inv-empty', 'Dosa Corner');
  return {
    ctx: { f, off, empty },
    emails: { owner: f.host.email, manager: mgr.email, staff: staff.email, off: off.email, empty: empty.email },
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
        await page.unrouteAll({ behavior: 'ignoreErrors' });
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
        await page.screenshot({ path: `${ROOT}${shot.name}-${width}-${theme}.png`, fullPage: shot.full === true });
        await page.keyboard.press('Escape').catch(() => {});
      }
    }
  }
  await context.close();
}

test('inventory screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  // Only the stock shots: the catalog/POS shots (inv06–inv10) live beside these.
  if (!only)
    for (const f of readdirSync(ROOT))
      if (/^(inv0[1-5]|inv20|inv-settings)/.test(f) && f.endsWith('.png')) rmSync(`${ROOT}${f}`);
  const { ctx, emails } = await seed();
  for (const who of ['manager', 'staff', 'owner', 'off', 'empty'] as const) {
    const list = shots.filter((s) => s.as === who && (!only || only.some((o) => s.name.startsWith(o))));
    if (list.length === 0) continue;
    await shoot(browser, list, ctx, emails[who]);
  }
});

// inv06–inv10 (catalog recipes, POS, storefront) live beside it.
import './inventory-coupling.cases';
