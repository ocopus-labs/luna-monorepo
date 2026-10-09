import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';
import { teamMember, teamOwner } from '../e2e/team-fixtures';
import { enableExpenses } from '../e2e/expense-fixtures';
import {
  backdateSale,
  gstSale,
  lastMonthNoon,
  refundUpi,
  registerForGst,
  registeredBuyer,
  seedGstMenu,
} from '../e2e/gst-fixtures';

/**
 * Design-review screenshots of Finance phase C (finance-brief §8.4; fn14,
 * fn15 and fn16c) into docs/frontend/design/screens/finance: the GST month
 * (payable, adjustment carried forward, not registered), the GST return
 * preview, the Exports page with accounting history, and STAFF on GST. Only
 * these files are replaced; phase A and B shots are left alone.
 *
 *   SHOTS=fn14a WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts finance-gst
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/finance/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };
const ALL = [375, 768, 1024, 1280];
const MINE = /^fn(14|15|16c)/;

type Who = 'accountant' | 'owner' | 'quiet' | 'plain' | 'staff';

interface Ctx {
  host: Owner;
  quiet: Owner;
  plain: Owner;
}

interface Shot {
  name: string;
  path: (ctx: Ctx) => string;
  widths: readonly number[];
  as: Who;
  act?: (page: Page) => Promise<void>;
  full?: boolean;
}

const shots: Shot[] = [
  {
    name: 'fn14a-gst-month-payable',
    path: ({ host }) => `${host.business.base}/gst`,
    widths: ALL,
    as: 'accountant',
    full: true,
  },
  {
    name: 'fn14b-gst-adjustment-carried-forward',
    path: ({ quiet }) => `${quiet.business.base}/gst`,
    widths: ALL,
    as: 'quiet',
    full: true,
  },
  {
    name: 'fn14c-gst-not-registered',
    path: ({ plain }) => `${plain.business.base}/gst`,
    widths: ALL,
    as: 'plain',
  },
  {
    name: 'fn14d-gst-how-calculated',
    path: ({ host }) => `${host.business.base}/gst`,
    widths: [375, 1280],
    as: 'owner',
    full: true,
    act: async (p) => {
      await p.getByRole('button', { name: 'How this is calculated' }).click();
    },
  },
  {
    name: 'fn15a-exports',
    path: ({ host }) => `${host.business.base}/exports`,
    widths: [375, 768, 1280],
    as: 'accountant',
    full: true,
  },
  {
    name: 'fn15b-exports-gst-preview',
    path: ({ host }) => `${host.business.base}/exports`,
    widths: [375, 768, 1280],
    as: 'accountant',
    act: async (p) => {
      await p.getByRole('button', { name: 'Preview' }).click();
      await p.getByRole('dialog').getByText('Net GST payable').waitFor();
    },
  },
  {
    name: 'fn15c-exports-custom-range',
    path: ({ host }) => `${host.business.base}/exports`,
    widths: [375, 1280],
    as: 'owner',
    act: async (p) => {
      const acc = p.getByRole('region', { name: 'Accounting software' });
      await expect(async () => {
        await acc.getByRole('button', { name: /^Period/ }).click();
        await expect(p.getByRole('option', { name: 'Custom dates' })).toBeVisible({
          timeout: 1500,
        });
      }).toPass({ timeout: 20_000 });
      await p.getByRole('option', { name: 'Custom dates' }).click();
      await acc.scrollIntoViewIfNeeded();
    },
  },
  {
    name: 'fn16c-gst-staff-forbidden',
    path: ({ host }) => `${host.business.base}/gst`,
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
      if (attempt >= 4) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);
}

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

async function seed(): Promise<{ ctx: Ctx; emails: Record<Who, string> }> {
  const host = await teamOwner('shots-gst', 'Masala Junction', 'Asha Kulkarni');
  await registerForGst(host);
  await enableExpenses(host);
  const menu = await seedGstMenu(host);
  const neha = await teamMember(host, 'shots-gst-neha', 'accountant', 'Neha Gupta');
  const priya = await teamMember(host, 'shots-gst-priya', 'staff', 'Priya Sharma');

  const thali = (quantity: number) => ({
    menuItemId: menu.thali,
    name: 'Veg thali',
    quantity,
    basePrice: 280,
  });
  const biryani = (quantity: number) => ({
    menuItemId: menu.biryani,
    name: 'Hyderabadi biryani',
    quantity,
    basePrice: 360,
  });
  const cola = (quantity: number) => ({
    menuItemId: menu.cola,
    name: 'Cola (bottled)',
    quantity,
    basePrice: 60,
  });
  // This month: dine-in style tickets, one with a discount, mixed rates.
  for (const [lines, discount] of [
    [[thali(4)], { type: 'fixed' as const, value: 120 }],
    [[biryani(2), cola(3)], undefined],
    [[thali(2), cola(2)], undefined],
    [[biryani(3)], { type: 'percentage' as const, value: 10 }],
    [[thali(1), biryani(1)], undefined],
    [[cola(6)], undefined],
  ] as const) {
    await gstSale(host, [...lines], discount ? { discount } : {});
  }
  const acme = await registeredBuyer(host, 'Acme Foods LLP');
  await gstSale(host, [thali(20), cola(20)], { customerId: acme });
  // Two of last month's sales refunded this month: credit notes.
  for (const [lines, share] of [
    [[biryani(2)], 1],
    [[thali(3), cola(2)], 0.5],
  ] as const) {
    const old = await gstSale(host, [...lines]);
    await backdateSale(old.orderId, old.paymentId, lastMonthNoon());
    await refundUpi(host, old.paymentId, Math.round(old.total * share * 100) / 100);
  }
  // Accounting history: a Tally file for last month and a Zoho file today.
  await host.call('POST', `/api/v1/business/${host.business.id}/accounting/export`, {
    provider: 'zoho',
    startDate: today(),
    endDate: today(),
  });

  // A month with more credited than invoiced (fn14b).
  const quiet = await teamOwner('shots-gst-quiet', 'Chai Point Indiranagar', 'Meera Iyer');
  await registerForGst(quiet);
  const qm = await seedGstMenu(quiet);
  const old = await gstSale(quiet, [
    { menuItemId: qm.thali, name: 'Veg thali', quantity: 3, basePrice: 280 },
  ]);
  await backdateSale(old.orderId, old.paymentId, lastMonthNoon());
  await refundUpi(quiet, old.paymentId, old.total);

  // A business not on GST (fn14c).
  const plain = await teamOwner('shots-gst-plain', 'Udupi Corner', 'Ravi Rao');

  return {
    ctx: { host, quiet, plain },
    emails: {
      accountant: neha.email,
      owner: host.email,
      quiet: quiet.email,
      plain: plain.email,
      staff: priya.email,
    },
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
          await shot.act?.(page);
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

test('finance GST and exports screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  // Only this phase's files are replaced.
  if (!only) {
    for (const f of readdirSync(ROOT))
      if (MINE.test(f) && f.endsWith('.png')) rmSync(`${ROOT}${f}`);
  }
  const { ctx, emails } = await seed();
  for (const who of ['accountant', 'owner', 'quiet', 'plain', 'staff'] as const) {
    const list = shots.filter(
      (s) => s.as === who && (!only || only.some((o) => s.name.startsWith(o))),
    );
    if (list.length === 0) continue;
    await shoot(browser, list, ctx, emails[who]);
  }
});
