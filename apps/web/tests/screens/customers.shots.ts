import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { owner, type Owner } from '../e2e/catalog-fixtures';
import { customersFixture, type CustomersFixture } from '../e2e/customers-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of Customers phase A (customers-brief §12.4,
 * phase A rows as cus01–cus09) into docs/frontend/design/screens/customers,
 * at 375 / 768 / 1024 / 1280, light and dark.
 *
 *   SHOTS=cus04 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts customers.shots
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/customers/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };
const ALL = [375, 768, 1024, 1280] as const;

type Who = 'manager' | 'staff' | 'accountant' | 'empty';
interface Ctx {
  f: CustomersFixture;
  empty: Owner;
}
interface Shot {
  name: string;
  path: (ctx: Ctx) => string;
  widths: readonly number[];
  as: Who;
  act?: (page: Page, ctx: Ctx) => Promise<void>;
}

const list = (c: Ctx) => `${c.f.host.business.base}/customers`;
const profile = (c: Ctx, id: string) => `${list(c)}?customer=${id}`;

async function searchFor(page: Page, term: string) {
  const box = page.getByRole('searchbox', { name: /Search/ });
  await box.fill(term);
  await page.waitForTimeout(1200);
}
async function sheetMenu(page: Page, name: string) {
  await page.getByRole('button', { name: `More for ${name}` }).click();
}

const shots: Shot[] = [
  { name: 'cus01-list-manager', path: list, widths: ALL, as: 'manager' },
  { name: 'cus02-list-staff-masked', path: list, widths: [375, 1024], as: 'staff' },
  {
    name: 'cus03a-search-exact-match',
    path: list,
    widths: [375, 1280],
    as: 'manager',
    act: (p, c) => searchFor(p, c.f.ravi.phone.slice(3)),
  },
  {
    name: 'cus03b-search-partial-no-match',
    path: list,
    widths: [375, 1280],
    as: 'manager',
    act: (p, c) => searchFor(p, c.f.ravi.phone.slice(3, 9)),
  },
  { name: 'cus04-profile-overview-orders', path: (c) => profile(c, c.f.asha.id), widths: ALL, as: 'manager' },
  {
    name: 'cus05a-profile-consent-history',
    path: (c) => profile(c, c.f.asha.id),
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('heading', { name: 'Marketing consent' }).scrollIntoViewIfNeeded();
    },
  },
  {
    name: 'cus05b-record-consent-dialog',
    path: (c) => profile(c, c.f.meera.id),
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('button', { name: 'Record consent' }).click();
      await p.getByRole('dialog', { name: 'Record email consent' }).getByRole('checkbox').check();
    },
  },
  {
    name: 'cus05c-profile-staff-readonly',
    path: (c) => profile(c, c.f.asha.id),
    widths: [375, 1280],
    as: 'staff',
  },
  {
    name: 'cus06a-new-customer-dialog',
    path: (c) => `${list(c)}?new=1`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      const d = p.getByRole('dialog', { name: 'New customer' });
      await d.getByLabel('Name').fill('Zoya Mirza');
      await d.getByLabel('Mobile number').fill('12345');
      await d.getByLabel('GSTIN').fill('29ABC');
      await d.getByRole('button', { name: 'Add customer' }).click();
    },
  },
  {
    name: 'cus06b-phone-exists',
    path: (c) => `${list(c)}?new=1`,
    widths: [375, 1280],
    as: 'manager',
    act: async (p, c) => {
      const d = p.getByRole('dialog', { name: 'New customer' });
      await d.getByLabel('Name').fill('Ravi K');
      await d.getByLabel('Mobile number').fill(c.f.ravi.phone);
      await d.getByRole('button', { name: 'Add customer' }).click();
      await p.waitForTimeout(800);
    },
  },
  {
    name: 'cus07a-merge-compare',
    path: (c) => profile(c, c.f.asha.id),
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p, c) => {
      await sheetMenu(p, 'Asha Rao');
      await p.getByRole('menuitem', { name: /Merge with another/ }).click();
      const d = p.getByRole('dialog', { name: 'Merge with another customer' });
      await d.getByRole('searchbox').fill(c.f.ashaDup.phone);
      await d.getByRole('list', { name: 'Matches' }).getByRole('button').first().click();
      await p.waitForTimeout(800);
    },
  },
  {
    name: 'cus07b-merge-confirm',
    path: (c) => profile(c, c.f.asha.id),
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p, c) => {
      await sheetMenu(p, 'Asha Rao');
      await p.getByRole('menuitem', { name: /Merge with another/ }).click();
      const d = p.getByRole('dialog', { name: 'Merge with another customer' });
      await d.getByRole('searchbox').fill(c.f.ashaDup.phone);
      await d.getByRole('list', { name: 'Matches' }).getByRole('button').first().click();
      await d.getByRole('button', { name: 'Continue' }).click();
      await p.waitForTimeout(500);
    },
  },
  {
    name: 'cus07c-duplicates-queue',
    path: list,
    widths: [375, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('button', { name: 'Review', exact: true }).click();
      await p.waitForTimeout(600);
    },
  },
  {
    name: 'cus08a-erase-dialog',
    path: (c) => profile(c, c.f.meera.id),
    widths: [375, 1280],
    as: 'manager',
    act: async (p) => {
      await sheetMenu(p, 'Meera Iyer');
      await p.getByRole('menuitem', { name: 'Erase this customer' }).click();
      await p.getByRole('dialog', { name: /^Erase Meera/ }).getByRole('textbox').fill('Meera');
    },
  },
  { name: 'cus08b-erased-row', path: (c) => `${list(c)}?status=erased`, widths: [375, 1280], as: 'manager' },
  { name: 'cus09a-accountant-figures-only', path: list, widths: [375, 1280], as: 'accountant' },
  { name: 'cus09b-empty', path: (c) => `${c.empty.business.base}/customers`, widths: [375, 1280], as: 'empty' },
  {
    name: 'cus09c-loading',
    path: list,
    widths: [375, 1280],
    as: 'manager',
    act: async (p, c) => {
      await p.route('**/customers?*', (r) => setTimeout(() => void r.continue().catch(() => {}), 15_000));
      await p.goto(`${list(c)}?status=active`);
      await p.waitForTimeout(800);
    },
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
          console.warn(`${shot.name} @${width}: ${String(error).split('\n')[0]}`);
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

test('customers screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only) for (const f of readdirSync(ROOT)) if (/^cus\d/.test(f) && f.endsWith('.png')) rmSync(`${ROOT}${f}`);
  const f = await customersFixture(`shots-cus-${Date.now()}`, 'Masala Junction');
  // One erased customer for the erased-row shot.
  const gone = await f.host.call<{ customer: { id: string } }>(
    'POST',
    `/api/v1/business/${f.host.business.id}/customers`,
    { name: 'Dev Malhotra', phone: '+919811100099' },
  ).catch(() => null);
  if (gone)
    await f.host.call('POST', `/api/v1/business/${f.host.business.id}/customers/${gone.customer.id}/erase`, {
      confirmName: 'Dev Malhotra',
    });
  const empty = await owner(`shots-cus-empty-${Date.now()}`, 'Dosa Corner');
  const ctx: Ctx = { f, empty };
  const emails: Record<Who, string> = {
    manager: f.manager.email,
    staff: f.staff.email,
    accountant: f.accountant.email,
    empty: empty.email,
  };
  for (const who of ['manager', 'staff', 'accountant', 'empty'] as const) {
    const batch = shots.filter((s) => s.as === who && (!only || only.some((o) => s.name.startsWith(o))));
    if (batch.length) await shoot(browser, batch, ctx, emails[who]);
  }
});
