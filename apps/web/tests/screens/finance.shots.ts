import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import pg from 'pg';
import type { Owner } from '../e2e/catalog-fixtures';
import { createOrder } from '../e2e/orders-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';
import { istAt, teamMember, teamOwner, type TeamMemberFixture } from '../e2e/team-fixtures';
import {
  backdatePayment,
  openDrawer,
  refundPayment,
  sale,
  seedClosedSession,
  seedFailedRefund,
  seedFinanceMenu,
  seedPendingGatewayRefund,
  splitSale,
  type FinanceMenu,
} from '../e2e/finance-fixtures';

/**
 * Design-review screenshots of Finance phase A (finance-brief §8.4; fn01–fn08)
 * into docs/frontend/design/screens/finance: payments, the payment sheet, the
 * STAFF own-shift view, the drawer closed / open / closing, history and the
 * session sheet, at 375 / 768 / 1024 / 1280, light and dark.
 *
 *   SHOTS=fn01,fn06 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts finance
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/finance/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };
const ALL = [375, 768, 1024, 1280];

type Who = 'owner' | 'manager' | 'staff' | 'owner2';

interface Ctx {
  host: Owner;
  quiet: Owner;
  sheetPayment: string;
}

interface Shot {
  name: string;
  path: (ctx: Ctx) => string;
  widths: readonly number[];
  as: Who;
  act?: (page: Page, ctx: Ctx) => Promise<void>;
  full?: boolean;
}

const openClose = async (p: Page) => {
  await p.getByRole('button', { name: 'Close drawer' }).first().click();
  await p.getByRole('dialog').waitFor();
  await p.waitForTimeout(300);
};

const countShort = async (p: Page, short = 40) => {
  await openClose(p);
  const d = p.getByRole('dialog');
  // The seeded drawer expects a round figure; count ₹40 short of it.
  const text = (await d.getByText(/^Expected ₹/).textContent()) ?? '';
  const expected = Number((/₹([\d,]+\.\d{2})/.exec(text)?.[1] ?? '0').replace(/,/g, ''));
  const target = expected - short;
  const five = Math.floor(target / 500);
  let rest = target - five * 500;
  const hundreds = Math.floor(rest / 100);
  rest -= hundreds * 100;
  const tens = Math.floor(rest / 10);
  rest -= tens * 10;
  await d.getByRole('textbox', { name: 'Number of ₹500 notes' }).fill(String(five));
  await d.getByRole('textbox', { name: 'Number of ₹100 notes' }).fill(String(hundreds));
  if (tens) await d.getByRole('textbox', { name: 'Number of ₹10 notes' }).fill(String(tens));
  if (rest)
    await d.getByRole('textbox', { name: 'Number of ₹1 coins' }).fill(String(Math.round(rest)));
  return d;
};

const shots: Shot[] = [
  {
    name: 'fn01-payments-today',
    path: ({ host }) => `${host.business.base}/payments`,
    widths: ALL,
    as: 'manager',
    full: true,
  },
  {
    name: 'fn02-payments-filtered-page2',
    path: ({ host }) =>
      `${host.business.base}/payments?status=partially_refunded&method=upi&page=2`,
    widths: [375, 1280],
    as: 'manager',
    full: true,
  },
  {
    name: 'fn03-payment-sheet-refunds',
    path: ({ host, sheetPayment }) => `${host.business.base}/payments?payment=${sheetPayment}`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('dialog').getByText('Refunds').waitFor();
    },
  },
  {
    name: 'fn04-staff-own-shift',
    path: ({ host }) => `${host.business.base}/payments`,
    widths: [375, 1024],
    as: 'staff',
    full: true,
  },
  {
    name: 'fn05a-drawer-closed',
    path: ({ quiet }) => `${quiet.business.base}/cash-drawer`,
    widths: [375, 1024, 1280],
    as: 'owner2',
    full: true,
  },
  {
    name: 'fn05b-open-dialog',
    path: ({ quiet }) => `${quiet.business.base}/cash-drawer`,
    widths: [375, 1024, 1280],
    as: 'owner2',
    act: async (p) => {
      await p.getByRole('button', { name: 'Open drawer' }).click();
      await p.getByLabel(/Opening float/).fill('2000');
    },
  },
  {
    name: 'fn05c-already-open',
    path: ({ quiet }) => `${quiet.business.base}/cash-drawer`,
    widths: [375, 1024, 1280],
    as: 'owner2',
    act: async (p) => {
      await p.route('**/cash-drawer/open', (route) =>
        route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 409,
            code: 'DRAWER_ALREADY_OPEN',
            message: ['The cash drawer is already open.'],
          }),
        }),
      );
      await p.getByRole('button', { name: 'Open drawer' }).click();
      await p.getByLabel(/Opening float/).fill('1500');
      await p.getByRole('dialog').getByRole('button', { name: 'Open drawer' }).click();
      await p.getByText('Someone already opened the drawer').waitFor();
      await p.unroute('**/cash-drawer/open');
    },
  },
  {
    name: 'fn06-drawer-open',
    path: ({ host }) => `${host.business.base}/cash-drawer`,
    widths: ALL,
    as: 'manager',
    full: true,
  },
  {
    name: 'fn07a-close-count-short-note',
    path: ({ host }) => `${host.business.base}/cash-drawer`,
    widths: ALL,
    as: 'manager',
    act: async (p) => {
      const d = await countShort(p, 140);
      await d.getByRole('button', { name: 'Close drawer' }).click();
    },
  },
  {
    name: 'fn07b-close-enter-total',
    path: ({ host }) => `${host.business.base}/cash-drawer`,
    widths: ALL,
    as: 'manager',
    act: async (p) => {
      await openClose(p);
      const d = p.getByRole('dialog');
      await d
        .getByRole('radio', { name: 'Enter total' })
        .or(d.getByRole('button', { name: 'Enter total' }))
        .first()
        .click();
      await d.getByLabel(/Counted total/).fill('5000');
    },
  },
  {
    name: 'fn07c-close-confirm',
    path: ({ host }) => `${host.business.base}/cash-drawer`,
    widths: ALL,
    as: 'manager',
    act: async (p) => {
      const d = await countShort(p);
      await d.getByLabel(/Notes/).fill('Gave ₹40 change from the tips jar');
      await d.getByRole('button', { name: 'Close drawer' }).click();
      await p.getByRole('dialog', { name: 'Close the drawer?' }).waitFor();
    },
  },
  {
    name: 'fn07d-close-blind-staff',
    path: ({ host }) => `${host.business.base}/cash-drawer`,
    widths: ALL,
    as: 'staff',
    act: async (p) => {
      await countShort(p).catch(async () => {
        // A blind sheet has no expected line to read; count a fixed float.
        const d = p.getByRole('dialog');
        await d.getByRole('textbox', { name: 'Number of ₹500 notes' }).fill('9');
        await d.getByRole('textbox', { name: 'Number of ₹100 notes' }).fill('6');
      });
    },
  },
  {
    name: 'fn08a-drawer-history',
    path: ({ host }) => `${host.business.base}/cash-drawer`,
    widths: [375, 1024, 1280],
    as: 'manager',
    full: true,
    act: async (p) => {
      await p.getByRole('heading', { name: 'History' }).scrollIntoViewIfNeeded();
    },
  },
  {
    name: 'fn08b-session-sheet',
    path: ({ host }) => `${host.business.base}/cash-drawer`,
    widths: [375, 1024, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('region', { name: 'Drawer history' }).getByRole('button').nth(1).click();
      await p.getByRole('dialog').getByText('Reconciliation').first().waitFor();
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

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function seed(): Promise<{ ctx: Ctx; emails: Record<Who, string> }> {
  const host = await teamOwner('shots-fin', 'Masala Junction', 'Asha Kulkarni');
  const menu: FinanceMenu = await seedFinanceMenu(host);
  const ravi: TeamMemberFixture = await teamMember(host, 'shots-fin-ravi', 'manager', 'Ravi Menon');
  const priya: TeamMemberFixture = await teamMember(
    host,
    'shots-fin-priya',
    'staff',
    'Priya Sharma',
  );

  // Drawer history: last week's closes, one short with a note, one over.
  const past = [
    { d: 6, exp: 6820, act: 6820 },
    { d: 5, exp: 7410, act: 7370, notes: 'Short ₹40: change given from the tips jar' },
    { d: 4, exp: 5960, act: 5960 },
    { d: 3, exp: 8230, act: 8250 },
    { d: 2, exp: 6545, act: 6545 },
    { d: 1, exp: 7120, act: 7120 },
  ];
  for (const s of past) {
    await seedClosedSession(host, {
      openedBy: s.d % 2 ? priya.userId : ravi.userId,
      closedBy: ravi.userId,
      openedAt: istAt(s.d, '09:02'),
      closedAt: istAt(s.d, '23:10'),
      opening: 2000,
      expected: s.exp,
      actual: s.act,
      notes: s.notes,
    });
  }

  // Today: Priya opened the drawer with the float; a day of sales by method.
  await openDrawer(priya.call, host, 2000);
  const cashSales = [
    await sale(host, menu.thali, 'Veg thali', 280, 'cash', { as: priya.call, quantity: 2 }),
    await sale(host, menu.paneer, 'Paneer tikka', 260, 'cash', { as: priya.call }),
    await sale(host, menu.chai, 'Masala chai', 40, 'cash', { quantity: 3 }),
    await sale(host, menu.lassi, 'Sweet lassi', 90, 'cash', { as: priya.call, quantity: 2 }),
  ];
  await splitSale(host, menu.thali, 'Veg thali', 280, 100);
  await sale(host, menu.paneer, 'Paneer tikka', 260, 'card', { quantity: 2 });
  await sale(host, menu.thali, 'Veg thali', 280, 'card');
  await sale(host, menu.lassi, 'Sweet lassi', 90, 'wallet');
  const sheet = await sale(host, menu.thali, 'Veg thali', 280, 'upi', { quantity: 3 });
  await sale(host, menu.chai, 'Masala chai', 40, 'upi', { as: priya.call, quantity: 2 });
  await refundPayment(host, cashSales[0]!.paymentId, 120, 'cash', 'One thali sent back cold');
  // A sale yesterday refunded today counts on today's Refunded (D2).
  const yesterday = await sale(host, menu.paneer, 'Paneer tikka', 260, 'upi');
  await backdatePayment(yesterday.paymentId, istAt(1, '20:40'));
  await refundPayment(host, yesterday.paymentId, 260, 'upi', 'Wrong order delivered');

  // fn03: one payment with a completed, a pending-at-gateway and a failed refund.
  await refundPayment(host, sheet.paymentId, 280, 'cash', 'Customer left early');
  await seedFailedRefund(host, sheet.paymentId, 150, ravi.userId);
  await seedPendingGatewayRefund(host, sheet.paymentId, 100, ravi.userId);

  // fn02: enough partly refunded UPI payments for a second page.
  for (let i = 0; i < 22; i++) {
    const s = await sale(host, menu.lassi, 'Sweet lassi', 90, 'upi', { quantity: 2 });
    await refundPayment(host, s.paymentId, 30, 'cash', 'Less sugar, partial refund');
  }

  // A pending self-report (customer says they paid by UPI).
  const order = await createOrder(host, {
    orderType: 'takeaway',
    items: [{ menuItemId: menu.thali, name: 'Veg thali', quantity: 2, basePrice: 280 }],
  });
  await db((c) =>
    c.query(
      `insert into payments (id, restaurant_id, order_id, order_number, payment_number, amount, currency, method, status, customer_info, tax_details, refunds, idempotency_key, created_at, updated_at)
       values (gen_random_uuid()::text, $1, $2, $3, $4, 560, 'INR', 'upi', 'pending', '{"name":"Karan Mehta"}', '{}', '{}', $5, timezone('utc', now()) - interval '12 minutes', timezone('utc', now()))`,
      [
        host.business.id,
        order.id,
        order.orderNumber,
        `PAY-SR-${Date.now()}`,
        `self-report:${order.id}`,
      ],
    ),
  );

  // A second business whose drawer is closed (fn05).
  const quiet = await teamOwner('shots-fin-quiet', 'Chai Point Indiranagar', 'Meera Iyer');
  await openDrawer(quiet.call, quiet, 1500);
  await db((c) =>
    c.query(
      `update cash_drawer_sessions set status = 'closed', closed_by_id = opened_by_id, expected_amount = 4210, actual_amount = 4210, difference = 0,
         opened_at = $2, closed_at = $3 where restaurant_id = $1`,
      [quiet.business.id, istAt(1, '08:30').toISOString(), istAt(1, '23:10').toISOString()],
    ),
  );

  return {
    ctx: { host, quiet, sheetPayment: sheet.paymentId },
    emails: { owner: host.email, manager: ravi.email, staff: priya.email, owner2: quiet.email },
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

test('finance screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only) for (const f of readdirSync(ROOT)) if (f.endsWith('.png')) rmSync(`${ROOT}${f}`);
  const { ctx, emails } = await seed();
  for (const who of ['manager', 'staff', 'owner2', 'owner'] as const) {
    const list = shots.filter(
      (s) => s.as === who && (!only || only.some((o) => s.name.startsWith(o))),
    );
    if (list.length === 0) continue;
    await shoot(browser, list, ctx, emails[who]);
  }
});
