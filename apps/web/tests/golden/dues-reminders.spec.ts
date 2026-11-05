import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { test, type Page } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import { expectNoA11yViolations, grantFeatures, settle } from '../e2e/support';
import {
  expect,
  goldenOwner,
  openPage,
  seedCatalog,
  signInAs,
  watchConsole,
} from './golden-fixtures';

// RX-69 dues reminders (web): send by hand from Finance › Receivables, then
// open a statement link, in the browser over the real API on pos_test.
//
// 1. Through the API: a customer with an `example.test` email, credit terms
//    and a counter sale on account; the bill's due date is moved 12 days
//    back (pos_test only), so it is late and due a reminder.
// 2. Receivables › "Due a reminder" lists them; tick the row → "Remind 1
//    customer" opens the preview: the masked address and the message.
// 3. Send: the API runs with MAIL_DELIVERY=off (nothing leaves; never a
//    real mailbox). The account shows the reminder in its log, by the
//    owner, at the balance owed.
// 4. The schedule (Reminders) opens off, as every business starts.
// 5. A statement link (seeded with a known token: the sent one's token is
//    only ever in the email) opens without a login: the business, the bill,
//    the balance, the UPI pay button.
//
// Screenshots (light + dark, 1280 + 800, the statement also at 390):
// RX69_SHOTS_DIR.

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.RX69_SHOTS_DIR ?? '';
const run = Date.now().toString(36);
let host: Owner;
let customerId = '';
let total = 0;
const email = `qa.e2e+dues-${run}@example.test`;
const key = () => `golden-dues-${Date.now()}-${Math.random().toString(36).slice(2)}`;

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  if (!/\/pos_test(\?|$)/.test(url)) throw new Error('dues e2e: pos_test only');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Light + dark at 1280 and 800 (and any extra widths), full page. */
async function shoot(page: Page, name: string, widths: number[] = [1280, 800]): Promise<void> {
  if (!SHOTS) return;
  const original = page.viewportSize();
  for (const scheme of ['light', 'dark'] as const) {
    // The theme is applied once at load (app.html); flip it in place so an
    // open dialog stays open.
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle('dark', dark),
      scheme === 'dark',
    );
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await settle(page);
      await page.waitForTimeout(300);
      const label = width === 800 ? 'tablet' : width === 390 ? 'phone' : String(width);
      await page.screenshot({ path: `${SHOTS}/${name}-${label}-${scheme}.png`, fullPage: true });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  if (original) await page.setViewportSize(original);
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  host = await goldenOwner(`dues-${run}`, 'retail', `Asha Kirana ${run}`);
  const biz = `/api/v1/business/${host.business.id}`;
  await grantFeatures(host.business.id, ['menu']);
  const ids = await seedCatalog(host, { name: 'Staples', requiresKitchen: false }, [
    { name: 'Basmati rice 5 kg', price: 640 },
  ]);
  const created = await host.call<{ customer?: { id: string }; id?: string }>(
    'POST',
    `${biz}/customers`,
    { name: `Sharma Traders ${run}`, phone: `98765${String(Date.now()).slice(-5)}`, email },
  );
  customerId = created.customer?.id ?? created.id ?? '';
  expect(customerId).toBeTruthy();
  await host.call('PATCH', `${biz}/receivables/customers/${customerId}/credit`, {
    creditLimit: 10000,
    creditDays: 7,
  });
  const items = [
    {
      menuItemId: ids['Basmati rice 5 kg'],
      name: 'Basmati rice 5 kg',
      quantity: 2,
      basePrice: 640,
    },
  ];
  const quote = await host.call<{ pricing: { total: number } }>('POST', `${biz}/orders/quote`, {
    orderType: 'counter',
    items,
  });
  total = Number(quote.pricing.total);
  const sale = await host.call<{ order: { id: string; paymentStatus: string } }>(
    'POST',
    `${biz}/orders`,
    {
      orderType: 'counter',
      customerId,
      items,
      settle: { payments: [{ method: 'on_account', amount: total }] },
      idempotencyKey: key(),
    },
  );
  expect(sale.order.paymentStatus).toBe('paid');
  // The bill was put on account 19 days ago and fell due 12 days ago
  // (pos_test only), and the shop takes UPI.
  await db(async (c) => {
    await c.query(
      `update payments set created_at = now() - interval '19 days',
              client_captured_at = now() - interval '19 days'
        where order_id = $1 and business_id = $2`,
      [sale.order.id, host.business.id],
    );
    await c.query(
      `update orders set due_date = (now() at time zone 'Asia/Kolkata')::date - 12
        where id = $1 and business_id = $2`,
      [sale.order.id, host.business.id],
    );
    await c.query(
      `update businesses set settings = jsonb_set(settings, '{upi}',
         '{"enabled": true, "vpa": "ashakirana@okbank", "merchantName": "Asha Kirana"}'::jsonb)
        where id = $1`,
      [host.business.id],
    );
  });
});

// One signed-in owner page carries the walk through 2–4 (serial).
let page: Page;
let problems: string[] = [];
const name = () => `Sharma Traders ${run}`;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await browser.newPage();
  problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);
});

test.afterAll(async () => {
  await page?.close();
});

test('dues reminders: Receivables lists the late customer; the preview masks the address', async () => {
  test.setTimeout(300_000);
  // 2. Finance › Receivables › Due a reminder.
  await openPage(page, host, '/receivables?filter=remind');
  await expect(page.getByRole('heading', { level: 1, name: 'Receivables' })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: name() });
  await expect(row).toContainText('Due a reminder');
  await shoot(page, '1-receivables');
  await row.getByRole('checkbox').check();
  await page.locator('[data-dues-bulk]').click();
  const preview = page.locator('[data-dues-preview]');
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('q•••@example.test');
  await expect(preview).toContainText('A reminder about your account');
  await expect(preview).not.toContainText(email);
  await expectNoA11yViolations(page);
  await shoot(page, '2-preview');
});

test('dues reminders: send by hand records one manual reminder at the balance', async () => {
  test.setTimeout(300_000);
  // 3. Send (MAIL_DELIVERY=off on this API: nothing leaves).
  const preview = page.locator('[data-dues-preview]');
  await preview.getByRole('button', { name: 'Send to 1 customer' }).click();
  await expect(page.getByText('Reminder sent to 1 customer')).toBeVisible();
  const rows = await db((c) =>
    c.query(
      'select trigger, status, balance::text as balance from receivable_reminders where business_id = $1',
      [host.business.id],
    ),
  );
  expect(rows.rows).toHaveLength(1);
  expect(rows.rows[0].trigger).toBe('manual');
  expect(Number(rows.rows[0].balance)).toBe(total);
});

test('dues reminders: the account shows the reminder log', async () => {
  test.setTimeout(300_000);
  await openPage(page, host, `/receivables/${customerId}`);
  const log = page.locator('[data-dues-log]');
  await expect(log).toContainText('Sent by');
  await expectNoA11yViolations(page);
  await log.scrollIntoViewIfNeeded();
  await shoot(page, '3-reminder-log');
});

test('dues reminders: the schedule opens off', async () => {
  test.setTimeout(300_000);
  // 4. The schedule: off until the business turns it on.
  await openPage(page, host, '/receivables');
  await page.locator('[data-dues-schedule-open]').click();
  const settings = page.locator('[data-dues-settings]');
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('switch')).not.toBeChecked();
  await expect(settings).toContainText('waiting for approval');
  await expectNoA11yViolations(page);
  await shoot(page, '4-schedule-settings');
  await settings.getByRole('button', { name: 'Cancel' }).click();
});

/** A statement link with a known token (the sent one's is only in the email). */
async function seedStatementLink(): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db((c) =>
    c.query(
      `insert into customer_statement_links (id, business_id, customer_id, token_hash, expires_at)
       values (gen_random_uuid()::text, $1, $2, $3, now() + interval '14 days')`,
      [host.business.id, customerId, createHash('sha256').update(token).digest('hex')],
    ),
  );
  return token;
}

test('dues reminders: a statement link opens without a login', async ({ browser }) => {
  test.setTimeout(300_000);
  // 5. A statement link opens without a login.
  const token = await seedStatementLink();
  const guest = await browser.newContext({ locale: 'en-IN', reducedMotion: 'reduce' });
  const gp = await guest.newPage();
  await gp.setViewportSize({ width: 1280, height: 900 });
  await gp.goto(`/statement/${token}`);
  await expect(gp.getByText(`Asha Kirana ${run}`).first()).toBeVisible();
  await expect(gp.getByTestId('statement-bills')).toBeVisible();
  await expect(gp.getByRole('link', { name: /Pay .* by UPI/ })).toBeVisible();
  await expect(gp.locator('body')).not.toContainText(email);
  await expectNoA11yViolations(gp);
  await shoot(gp, '5-statement', [1280, 800, 390]);
  const missing = await gp.goto(`/statement/${'x'.repeat(43)}`);
  expect(missing?.status()).toBe(404);
  await guest.close();

  expect(problems).toEqual([]);
});
