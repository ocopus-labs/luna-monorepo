import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';
import { teamMember, teamOwner } from '../e2e/team-fixtures';
import {
  addExpense,
  approve,
  enableExpenses,
  istKey,
  markPaid,
  reject,
  seedCategories,
  seedGeneratedCopy,
} from '../e2e/expense-fixtures';

/**
 * Design-review screenshots of Finance phase B (finance-brief §8.4; fn09–fn13,
 * fn16) into docs/frontend/design/screens/finance: the expenses day with
 * deltas, status tabs and repeat badges; the add sheet with Repeats and its
 * errors; the expense sheet's timeline (approved, rejected, your own
 * pending); the approval queue and the reject dialog; month and range with
 * the category bars and the monthly trend; the feature-off state. Only
 * fn09–fn16 files are replaced; phase A's shots are left alone.
 *
 *   SHOTS=fn09,fn13 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts finance-expenses
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/finance/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };
const ALL = [375, 768, 1024, 1280];
const MINE = /^fn(09|1[0-3]|16[ab])/;

type Who = 'manager' | 'owner' | 'owner2';

interface Ctx {
  host: Owner;
  quiet: Owner;
  approved: string;
  rejected: string;
  ownPending: string;
}

interface Shot {
  name: string;
  path: (ctx: Ctx) => string;
  widths: readonly number[];
  as: Who;
  act?: (page: Page, ctx: Ctx) => Promise<void>;
  full?: boolean;
}

const sheet = (id: string) => async (p: Page) => {
  await p.getByRole('dialog').getByText(/Added/).first().waitFor();
  void id;
};

const shots: Shot[] = [
  {
    name: 'fn09-expenses-day',
    path: ({ host }) => `${host.business.base}/expenses`,
    widths: ALL,
    as: 'manager',
    full: true,
  },
  {
    name: 'fn10a-add-expense-repeats',
    path: ({ host }) => `${host.business.base}/expenses`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('button', { name: 'Add expense' }).first().click();
      const d = p.getByRole('dialog', { name: 'Add expense' });
      await d.waitFor();
      await d.getByLabel('Title').fill('Gas cylinder refill');
      await d.getByLabel('Amount').fill('1850');
      await d.getByLabel('Vendor').fill('Bharat Gas agency');
      await d.getByRole('switch', { name: 'Repeat this expense' }).click();
    },
  },
  {
    name: 'fn10b-add-expense-errors',
    path: ({ host }) => `${host.business.base}/expenses`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('button', { name: 'Add expense' }).first().click();
      const d = p.getByRole('dialog', { name: 'Add expense' });
      await d.waitFor();
      await d.getByLabel('Receipt link').fill('drive photo');
      await d.getByRole('button', { name: 'Add expense' }).click();
    },
  },
  {
    name: 'fn10c-add-expense-owner',
    path: ({ host }) => `${host.business.base}/expenses`,
    widths: [375, 1280],
    as: 'owner',
    act: async (p) => {
      await p.getByRole('button', { name: 'Add expense' }).first().click();
      const d = p.getByRole('dialog', { name: 'Add expense' });
      await d.waitFor();
      await d.getByLabel('Title').fill('Deep-clean of the kitchen');
      await d.getByLabel('Amount').fill('4500');
    },
  },
  {
    name: 'fn11a-sheet-approved',
    path: ({ host, approved }) => `${host.business.base}/expenses?expense=${approved}`,
    widths: [375, 1280],
    as: 'manager',
    act: async (p, c) => sheet(c.approved)(p),
  },
  {
    name: 'fn11b-sheet-rejected',
    path: ({ host, rejected }) => `${host.business.base}/expenses?expense=${rejected}`,
    widths: [375, 1280],
    as: 'manager',
    act: async (p, c) => sheet(c.rejected)(p),
  },
  {
    name: 'fn11c-sheet-own-pending',
    path: ({ host, ownPending }) => `${host.business.base}/expenses?expense=${ownPending}`,
    widths: [375, 1280],
    as: 'manager',
    act: async (p, c) => sheet(c.ownPending)(p),
  },
  {
    name: 'fn12a-approvals',
    path: ({ host }) => `${host.business.base}/expenses/approvals`,
    widths: [375, 768, 1280],
    as: 'manager',
    full: true,
  },
  {
    name: 'fn12b-reject-dialog',
    path: ({ host }) => `${host.business.base}/expenses/approvals`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('button', { name: 'Reject' }).first().click();
      await p
        .getByRole('alertdialog')
        .getByLabel('Reason')
        .fill('Same bill as yesterday’s market run');
    },
  },
  {
    name: 'fn13a-expenses-month',
    path: ({ host }) => `${host.business.base}/expenses/month`,
    widths: ALL,
    as: 'manager',
    full: true,
  },
  {
    name: 'fn13b-expenses-range',
    path: ({ host }) => `${host.business.base}/expenses/range`,
    widths: ALL,
    as: 'manager',
    full: true,
    act: async (p) => {
      await p.getByRole('heading', { name: 'By month' }).waitFor();
      await p.waitForTimeout(900);
    },
  },
  {
    name: 'fn13c-categories-dialog',
    path: ({ host }) => `${host.business.base}/expenses/month`,
    widths: [375, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('button', { name: 'More expense actions' }).click();
      await p.getByRole('menuitem', { name: 'Categories' }).click();
      await p
        .getByRole('dialog', { name: 'Expense categories' })
        .getByText('Rent', { exact: true })
        .waitFor();
    },
  },
  {
    name: 'fn16a-expenses-feature-off',
    path: ({ quiet }) => `${quiet.business.base}/expenses`,
    widths: [375, 1280],
    as: 'owner2',
  },
  {
    name: 'fn16b-expenses-loading',
    path: ({ host }) => `${host.business.base}/expenses`,
    widths: [375, 1280],
    as: 'manager',
    act: async (p, c) => {
      await p.route('**/api/v1/business/*/expenses?**', async () => {
        /* never answers: the skeleton stays */
      });
      await p.route('**/api/v1/business/*/expenses/summary?**', async () => {});
      await p.goto(`${c.host.business.base}/expenses?date=${istKey(-2)}`, {
        waitUntil: 'domcontentloaded',
      });
      await p.waitForTimeout(600);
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
  const host = await teamOwner('shots-exp', 'Masala Junction', 'Asha Kulkarni');
  await enableExpenses(host);
  const cat = await seedCategories(host);
  const ravi = await teamMember(host, 'shots-exp-ravi', 'manager', 'Ravi Menon');
  const priya = await teamMember(host, 'shots-exp-priya', 'staff', 'Priya Sharma');
  const kiran = await teamMember(host, 'shots-exp-kiran', 'manager', 'Kiran Rao');
  const owner = host.call;
  const today = istKey();

  // Today.
  const veg = await addExpense(priya.call, host, {
    title: 'Vegetables from the market',
    amount: 2340,
    categoryId: cat.groceries,
    expenseDate: today,
    vendorName: 'KR Market',
  });
  void veg;
  const milk = await addExpense(priya.call, host, {
    title: 'Milk and curd',
    amount: 960,
    categoryId: cat.groceries,
    expenseDate: today,
    vendorName: 'Nandini dairy',
    paymentMethod: 'upi',
    receiptNumber: 'ND-48213',
  });
  await approve(ravi.call, host, milk.id);
  const gas = await addExpense(priya.call, host, {
    title: 'Gas cylinder refill',
    amount: 1850,
    categoryId: cat.utilities,
    expenseDate: today,
    vendorName: 'Bharat Gas agency',
    isRecurring: true,
    recurringFrequency: 'weekly',
    recurringEndDate: istKey(84),
  });
  await approve(ravi.call, host, gas.id);
  await markPaid(owner, host, gas.id);
  const tap = await addExpense(priya.call, host, {
    title: 'Kitchen tap repair',
    amount: 1200,
    categoryId: cat.repairs,
    expenseDate: today,
    vendorName: 'Sri Ganesh plumbing',
  });
  await reject(ravi.call, host, tap.id, 'Already paid from petty cash on Monday');
  const own = await addExpense(ravi.call, host, {
    title: 'Staff lunch, double shift',
    amount: 640,
    categoryId: cat.staff,
    expenseDate: today,
    notes: 'Six people stayed back for the catering order.',
  });
  // Another manager's expense: it waits for an owner, not for Ravi.
  await addExpense(kiran.call, host, {
    title: 'Printer paper and till rolls',
    amount: 780,
    categoryId: cat.supplies,
    expenseDate: istKey(-1),
    vendorName: 'Sapna Stationers',
  });
  // The month's rent: a monthly template from last month, and its copy today.
  const rent = await addExpense(owner, host, {
    title: 'Shop rent',
    amount: 45000,
    categoryId: cat.rent,
    expenseDate: istKey(-30),
    paymentMethod: 'bank_transfer',
    isRecurring: true,
    recurringFrequency: 'monthly',
    vendorName: 'Lakshmi Properties',
  });
  // An owner's expense is approved as it is added (D8).
  await markPaid(owner, host, rent.id);
  await seedGeneratedCopy(rent.id, today);

  // Yesterday, for the deltas.
  for (const [title, amount, c] of [
    ['Vegetables from the market', 1980, cat.groceries],
    ['Cleaning supplies', 720, cat.supplies],
    ['Milk and curd', 960, cat.groceries],
  ] as const) {
    const e = await addExpense(priya.call, host, {
      title,
      amount,
      categoryId: c,
      expenseDate: istKey(-1),
    });
    await approve(ravi.call, host, e.id);
  }

  // Three months of spend for the month and range views.
  const plan: [string, number, string, number][] = [
    ['Vegetables and fruit', 2100, cat.groceries, 3],
    ['Rice, dal and atta', 8600, cat.groceries, 7],
    ['Electricity bill', 9400, cat.utilities, 12],
    ['Water cans', 600, cat.utilities, 5],
    ['Exhaust fan service', 2800, cat.repairs, 18],
    ['Takeaway boxes', 3150, cat.supplies, 9],
    ['Staff dinner', 1100, cat.staff, 14],
  ];
  for (let m = 0; m < 3; m++) {
    for (const [title, amount, c, day] of plan) {
      const offset = -(m * 30 + day);
      const e = await addExpense(priya.call, host, {
        title,
        amount: amount + m * 140,
        categoryId: c,
        expenseDate: istKey(offset),
      });
      if (m > 0 || day > 6) {
        await approve(ravi.call, host, e.id);
        if (m > 0) await markPaid(owner, host, e.id);
      }
    }
  }
  const dup = await addExpense(priya.call, host, {
    title: 'Vegetables (duplicate entry)',
    amount: 2100,
    categoryId: cat.groceries,
    expenseDate: istKey(-3),
  });
  await reject(ravi.call, host, dup.id, 'Entered twice');

  // A business without Expenses (fn16a).
  const quiet = await teamOwner('shots-exp-quiet', 'Chai Point Indiranagar', 'Meera Iyer');

  return {
    ctx: { host, quiet, approved: milk.id, rejected: tap.id, ownPending: own.id },
    emails: { manager: ravi.email, owner: host.email, owner2: quiet.email },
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
        await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
      }
    }
  }
  await context.close();
}

test('finance expenses screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  // Only this phase's files are replaced; phase A's fn01–fn08 stay.
  if (!only) {
    for (const f of readdirSync(ROOT))
      if (MINE.test(f) && f.endsWith('.png')) rmSync(`${ROOT}${f}`);
  }
  const { ctx, emails } = await seed();
  for (const who of ['manager', 'owner2', 'owner'] as const) {
    const list = shots.filter(
      (s) => s.as === who && (!only || only.some((o) => s.name.startsWith(o))),
    );
    if (list.length === 0) continue;
    await shoot(browser, list, ctx, emails[who]);
  }
});
