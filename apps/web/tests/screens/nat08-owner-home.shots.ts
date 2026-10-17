import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type Page } from '@playwright/test';
import pg from 'pg';
import { apiSession, member, setFeature, type Call, type Owner } from '../e2e/catalog-fixtures';
import { payCash } from '../e2e/orders-fixtures';
import {
  posOwner,
  seatOrder,
  seedPosMenu,
  seedTables,
  type PosMenuSeed,
} from '../e2e/pos-fixtures';
import { API_URL, expectNoA11yViolations, PASSWORD, settle } from '../e2e/support';

/**
 * NAT-08 Owner home and BE-NAT-01 remote approval, in a browser against a
 * local API on pos_test:
 *
 * - Owner home at 360/393/412, light and dark, each checked with axe: today's
 *   figures, the approvals inbox, alerts, and the approval sheet;
 * - end to end: STAFF asks for 25% off at the till ("Ask on a phone"), the
 *   E8 fan-out is logged for the owner (no amount in it), the owner approves
 *   on Owner home with a re-auth, the till claims the token and places the
 *   order, and the server applied exactly 25%;
 * - deny and expiry through the API; STAFF and ACCOUNTANT get 403 on the
 *   figures.
 *
 * The biometric path runs on the emulator (it needs the Android plugin).
 *
 *   E2E_BASE_URL=http://localhost:5180 E2E_API_URL=http://localhost:3080 E2E_DATABASE_URL=<pos_test> \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts nat08-owner-home.shots.ts
 */

const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/nat-08/', import.meta.url),
);
const DATA = (process.env.NAT08_DATA_DIR ?? tmpdir()).replace(/[\\/]$/, '');
const WIDTHS = [360, 393, 412] as const;
const THEMES = ['light', 'dark'] as const;

let host: Owner;
let menu: PosMenuSeed;
let staff: { email: string; call: Call };
let accountant: { email: string; call: Call };
let manager: { email: string; call: Call };

const biz = () => `/api/v1/business/${host.business.id}`;

async function db<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}

async function status(call: Call, path: string): Promise<number> {
  try {
    await call('GET', path);
    return 200;
  } catch (error) {
    const m = String(error).match(/\b(4\d\d|5\d\d)\b/);
    return m ? Number(m[1]) : 0;
  }
}

/** A raw API call that returns the status and JSON body, never throwing. */
async function raw(
  call: Call,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ ok: boolean; body: unknown; error: string }> {
  try {
    return { ok: true, body: await call(method, path, body), error: '' };
  } catch (error) {
    return { ok: false, body: null, error: String(error) };
  }
}

async function signedInPage(
  browser: Browser,
  email: string,
  view: { width: number; height?: number; theme?: 'light' | 'dark' },
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height ?? 860 },
    deviceScaleFactor: 2,
    isMobile: view.width < 600,
    hasTouch: view.width < 600,
    colorScheme: view.theme ?? 'light',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto('/login');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
  if (new URL(page.url()).pathname === '/consent') {
    await page.getByRole('button', { name: 'I’ve read this, continue' }).click();
  }
  return page;
}

/**
 * An FCM device for the owner, so E8 fans out to them. The token is fake:
 * FCM refuses it and the row is pruned after the first send, but the fan-out
 * is logged first. Re-register before each request that should reach them.
 */
async function ownerDevice(): Promise<void> {
  const sub = await host.call<{ id: string }>('PUT', '/api/v1/push/subscriptions', {
    channel: 'fcm',
    token: `nat08-fake-token-${crypto.randomUUID()}-${'x'.repeat(80)}`,
    deviceLabel: 'QA phone',
    platform: 'android',
    appVersion: '0.1.0',
  });
  await host.call('PUT', `${biz()}/push/subscriptions/${sub.id}`, { enabled: true, events: {} });
}

test.beforeAll(async () => {
  test.setTimeout(600_000);
  mkdirSync(OUT, { recursive: true });
  host = await posOwner(`nat08-${Date.now()}`, 'Spice Route');
  menu = await seedPosMenu(host);
  await setFeature(host, 'tables', true);
  const tables = await seedTables(host);
  // Today's sales: three paid takeaway orders and one open table.
  const items = [
    { menuItemId: menu.paneer, name: 'Paneer tikka', quantity: 2, basePrice: 260 },
    { menuItemId: menu.chai, name: 'Masala chai', quantity: 3, basePrice: 40 },
  ];
  for (let i = 0; i < 3; i++) {
    const r = await host.call<{ order: { id: string; pricing: { total: number } } }>(
      'POST',
      `${biz()}/orders`,
      {
        orderType: 'takeaway',
        items: items.slice(0, i + 1 > 2 ? 2 : i + 1),
        idempotencyKey: `nat08-${crypto.randomUUID()}`,
      },
    );
    await payCash(host, r.order.id, r.order.pricing.total);
  }
  if (tables[0]) await seatOrder(host, tables[0].id, items.slice(1));

  const m = await member(host, 'nat08-mgr', 'manager');
  manager = { email: m.email, call: await apiSession(m.email) };
  const s = await member(host, 'nat08-staff', 'staff');
  staff = { email: s.email, call: await apiSession(s.email) };
  const a = await member(host, 'nat08-acct', 'accountant');
  accountant = { email: a.email, call: await apiSession(a.email) };

  await ownerDevice();

  writeFileSync(
    `${DATA}/nat08-seed.json`,
    JSON.stringify(
      {
        owner: host.email,
        manager: manager.email,
        staff: staff.email,
        businessId: host.business.id,
        base: host.business.base,
        api: API_URL,
      },
      null,
      2,
    ),
  );
});

test('STAFF and ACCOUNTANT never reach the figures (403); owners and managers do', async () => {
  const path = `${biz()}/owner-home/today`;
  expect(await status(staff.call, path)).toBe(403);
  expect(await status(accountant.call, path)).toBe(403);
  expect(await status(staff.call, `${biz()}/manager-approvals/pending`)).toBe(403);
  expect(await status(manager.call, path)).toBe(200);
  const today = await host.call<{
    currency: string;
    range: { from: string; timeZone: string };
    netSales: { value: number };
    orders: number;
    bills: { value: number };
  }>('GET', path);
  expect(today.currency).toBe('INR');
  expect(today.range.timeZone).toBe('Asia/Kolkata');
  expect(today.bills.value).toBe(3);
  expect(today.netSales.value).toBeGreaterThan(0);
});

test('deny and expiry: the till hears both; an expired request can’t be approved', async () => {
  const create = () =>
    staff.call<{ id: string }>('POST', `${biz()}/manager-approvals/requests`, {
      discount: { type: 'percentage', value: 30 },
      subtotal: 600,
    });
  const denied = await create();
  await manager.call('POST', `${biz()}/manager-approvals/${denied.id}/reject`);
  const seen = await staff.call<{ status: string; decidedByName: string }>(
    'GET',
    `${biz()}/manager-approvals/requests/${denied.id}`,
  );
  expect(seen.status).toBe('denied');
  const claim = await raw(
    staff.call,
    'POST',
    `${biz()}/manager-approvals/requests/${denied.id}/claim`,
  );
  expect(claim.ok).toBe(false);
  expect(claim.error).toMatch(/409|MANAGER_APPROVAL_REQUEST_CLOSED/);

  // Expiry: age the request past its three minutes (pos_test only).
  const late = await create();
  await db(
    // Prisma keeps UTC in timestamp(3) columns.
    `update manager_approval_requests set expires_at = (now() at time zone 'utc') - interval '1 minute' where id = $1 and restaurant_id = $2`,
    [late.id, host.business.id],
  );
  const s = await staff.call<{ status: string }>(
    'GET',
    `${biz()}/manager-approvals/requests/${late.id}`,
  );
  expect(s.status).toBe('expired');
  // An old browser session can't use `session`; the password is right, but it's expired.
  const approve = await raw(host.call, 'POST', `${biz()}/manager-approvals/${late.id}/approve`, {
    reauth: { method: 'password', password: PASSWORD },
  });
  expect(approve.error).toMatch(/409|expired/i);

  // Without re-auth: 403 REAUTH_REQUIRED.
  const fresh = await create();
  const noProof = await raw(
    host.call,
    'POST',
    `${biz()}/manager-approvals/${fresh.id}/approve`,
    {},
  );
  expect(noProof.error).toMatch(/403|REAUTH_REQUIRED/);
  await staff.call('POST', `${biz()}/manager-approvals/requests/${fresh.id}/cancel`);
});

test('end to end: STAFF asks on a phone, the owner approves on Owner home, the till applies the server-checked discount', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const till = await signedInPage(browser, staff.email, { width: 1280, height: 800 });
  await till.goto(`${host.business.base}/pos`);
  await till.waitForLoadState('networkidle');
  await settle(till);
  const ticket = till.getByRole('complementary', { name: 'Order' });
  await till
    .locator('[data-tile-button]')
    .filter({ hasText: 'Masala chai' })
    .filter({ visible: true })
    .first()
    .click();
  await ticket.getByRole('button', { name: /^Order type/ }).click();
  await till.getByRole('menuitem', { name: 'Takeaway' }).click();
  await till.keyboard.press('F9');
  const d = till.getByRole('dialog', { name: 'Discount' });
  await d.getByLabel('Percent off').fill('25');
  await d.getByRole('button', { name: 'Apply' }).click();
  await expect(ticket.getByText('25% is over your 20% limit.')).toBeVisible();
  await ownerDevice();
  await ticket.getByRole('button', { name: 'Ask a manager' }).click();
  const approval = till.getByRole('dialog', { name: 'Manager approval' });
  await approval.getByRole('radio', { name: 'Ask on a phone' }).click();
  await approval.getByRole('button', { name: 'Send request' }).click();
  await expect(approval.getByText('Waiting for a manager')).toBeVisible();
  await approval.screenshot({ path: `${OUT}till-waiting-1280-light.png` });

  // The E8 fan-out was logged for the owner, with no amount or discount in it.
  const request = (
    await db<{ id: string }>(
      `select id from manager_approval_requests where restaurant_id = $1 and status = 'pending' order by created_at desc limit 1`,
      [host.business.id],
    )
  )[0]!;
  let log: { subject: string; body: string; metadata: Record<string, unknown> } | undefined;
  for (let i = 0; i < 40 && !log; i++) {
    log = (
      await db<{ subject: string; body: string; metadata: Record<string, unknown> }>(
        `select subject, body, metadata from notification_logs where restaurant_id = $1 and type = 'push' and metadata->>'event' = 'approval_request' and metadata->>'path' like '%' || $2 order by created_at desc limit 1`,
        [host.business.id, request.id],
      )
    )[0];
    if (!log) await till.waitForTimeout(500);
  }
  expect(log, 'E8 fan-out logged').toBeTruthy();
  expect(log!.subject).toBe('Approval requested');
  expect(`${log!.subject} ${log!.body}`).not.toMatch(/₹|%|\d+\.\d\d|discount/i);
  expect(log!.metadata.path).toBe(`${host.business.base}/owner?approval=${request.id}`);
  writeFileSync(`${DATA}/nat08-e8-log.json`, JSON.stringify(log, null, 2));

  // The owner opens the push's deep link on Owner home and approves with their password.
  const phone = await signedInPage(browser, host.email, { width: 393 });
  await phone.goto(`${host.business.base}/owner?approval=${request.id}`);
  const sheet = phone.getByRole('dialog', { name: 'Approve a discount?' });
  await expect(sheet.getByText('25% off')).toBeVisible({ timeout: 30_000 });
  // The approver sees the server-quoted cart and the most it takes off.
  await expect(sheet.getByText(/subtotal ₹40\.00 · takes off ₹10\.00/)).toBeVisible();
  // Outside the app there's no phone biometric: the password is the re-auth.
  await sheet.getByLabel('Your password').fill(PASSWORD);
  await sheet.screenshot({ path: `${OUT}approval-sheet-password-393-light.png` });
  await sheet.getByRole('button', { name: 'Approve' }).click();
  await expect(phone.getByText('Approved. The till can apply it now.')).toBeVisible();

  // The till hears it, claims the token, and the order goes through at 25%.
  await expect(approval).toBeHidden({ timeout: 30_000 });
  await expect(ticket.getByText(/^Discount · 25%/)).toBeVisible({ timeout: 20_000 });
  const created = till.waitForResponse(
    (r) => /\/orders$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST',
  );
  await ticket.getByRole('button', { name: /^Charge/ }).click();
  const order = (await (await created).json()) as {
    order: {
      id: string;
      pricing: { subtotal: number; discountAmount?: number; discount?: number };
    };
  };
  const row = (
    await db<{ pricing: Record<string, unknown>; discounts_applied: unknown }>(
      `select pricing, discounts_applied from orders where id = $1 and restaurant_id = $2`,
      [order.order.id, host.business.id],
    )
  )[0]!;
  writeFileSync(`${DATA}/nat08-e2e-order.json`, JSON.stringify(row, null, 2));
  expect(row.pricing.discountType).toBe('percentage');
  expect(Number(row.pricing.discountValue)).toBe(25);
  expect(Number(row.pricing.discountAmount)).toBe(10);
  const used = await db<{ used_at: Date | null; via: string }>(
    `select a.used_at, r.decided_via as via from manager_approval_requests r join manager_approvals a on a.id = r.approval_id where r.id = $1 and r.restaurant_id = $2`,
    [request.id, host.business.id],
  );
  expect(used[0]?.used_at).toBeTruthy();
  expect(used[0]?.via).toBe('password');
  await till.context().close();
  await phone.context().close();
});

test('Owner home and the approval sheet at 360/393/412, light and dark, with axe', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  // Two waiting requests: a new sale (percentage) and a fixed amount.
  await staff.call('POST', `${biz()}/manager-approvals/requests`, {
    discount: { type: 'percentage', value: 15 },
    subtotal: 1180,
  });
  await staff.call('POST', `${biz()}/manager-approvals/requests`, {
    discount: { type: 'fixed', value: 50 },
  });
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      const page = await signedInPage(browser, host.email, { width, height: 1400, theme });
      await page.goto(`${host.business.base}/owner`);
      await expect(page.locator('[data-approval-row]').first()).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('[data-owner-today] [data-figure-strip]')).toBeVisible();
      await page.waitForLoadState('networkidle');
      await settle(page);
      await page.waitForTimeout(400);
      await expectNoA11yViolations(page);
      await page.screenshot({ path: `${OUT}owner-home-${width}-${theme}.png`, fullPage: true });

      await page.locator('[data-approval-row]').first().click();
      const sheet = page.getByRole('dialog', { name: 'Approve a discount?' });
      await expect(sheet).toBeVisible();
      await page.waitForTimeout(300);
      await expectNoA11yViolations(page);
      await page.screenshot({ path: `${OUT}approval-sheet-${width}-${theme}.png` });
      await page.context().close();
    }
  }
  // Tablet width too.
  const tablet = await signedInPage(browser, host.email, { width: 820, height: 1180 });
  await tablet.goto(`${host.business.base}/owner`);
  await expect(tablet.locator('[data-approval-row]').first()).toBeVisible({ timeout: 30_000 });
  await tablet.waitForLoadState('networkidle');
  await expectNoA11yViolations(tablet);
  await tablet.screenshot({ path: `${OUT}owner-home-820-light.png`, fullPage: true });
  await tablet.context().close();
});

test('STAFF opening Owner home sees the role notice and makes no figures request', async ({
  browser,
}) => {
  const page = await signedInPage(browser, staff.email, { width: 393 });
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.goto(`${host.business.base}/owner`);
  await expect(page.getByText('Owner home is for owners and managers')).toBeVisible({
    timeout: 30_000,
  });
  expect(requests.some((u) => u.includes('/owner-home/'))).toBe(false);
  await page.screenshot({ path: `${OUT}owner-home-staff-393-light.png` });
  await page.context().close();
});
