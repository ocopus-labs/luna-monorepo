import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { END_CUSTOMER_NOTICE_VERSION } from '@ocopus/domain/browser';
import type { StoreSeed } from './store-fixtures';

/**
 * CX3 fixtures: a signed-in guest through the real customer auth (phone OTP;
 * with `SMS_SENDER=console` the code is read back from `pos_test`), and
 * orders placed through the real online checkout on the guest host, so the
 * account's per-business rows are linked exactly as in production.
 */

export async function db<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** A unique Indian mobile number for this run (+91 9xxxxxxxxx). */
export function testPhone(): string {
  const n = `${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-9);
  return `+919${n}`;
}

export interface GuestAccount {
  readonly id: string;
  readonly phone: string;
  readonly name: string;
}

/**
 * Sign the page's browser context in as a guest on `origin`: the account
 * (notice accepted, 18+) is created in the database, then the real
 * `phone-number/send-otp` → `verify` round trip sets the customer cookie.
 */
export async function signInGuest(page: Page, origin: string, name: string): Promise<GuestAccount> {
  const id = randomUUID();
  const phone = testPhone();
  await db((c) =>
    c.query(
      `insert into end_customers (id, name, phone_number, phone_number_verified, age_confirmed_at, notice_version, created_at, updated_at)
       values ($1, $2, $3, true, now(), $4, now(), now())`,
      [id, name, phone, END_CUSTOMER_NOTICE_VERSION],
    ),
  );
  const headers = { origin, 'content-type': 'application/json' };
  const sent = await page.request.post(`${origin}/api/customer-auth/phone-number/send-otp`, {
    headers,
    data: { phoneNumber: phone },
  });
  expect(sent.status(), await sent.text()).toBeLessThan(300);
  const row = await db((c) =>
    c.query<{ value: string }>(
      'select value from end_customer_verifications where identifier = $1 order by created_at desc limit 1',
      [phone],
    ),
  );
  const code = (row.rows[0]?.value ?? '').split(':')[0];
  expect(code).toMatch(/^\d{6}$/);
  const verified = await page.request.post(`${origin}/api/customer-auth/phone-number/verify`, {
    headers,
    data: { phoneNumber: phone, code },
  });
  expect(verified.status(), await verified.text()).toBeLessThan(300);
  return { id, phone, name };
}

/** Remove a test guest's account rows (the orders stay with their business). */
export async function forgetGuest(account: GuestAccount): Promise<void> {
  await db(async (c) => {
    await c.query('update customers set end_customer_id = null where end_customer_id = $1', [account.id]);
    await c.query('delete from end_customer_sessions where end_customer_id = $1', [account.id]);
    await c.query('delete from end_customer_addresses where end_customer_id = $1', [account.id]);
    await c.query('delete from end_customer_verifications where identifier = $1', [account.phone]);
    await c.query('delete from end_customers where id = $1', [account.id]);
  });
}

export interface PlacedTestOrder {
  readonly orderId: string;
  readonly trackingToken: string;
}

/**
 * Place a takeaway order (pay at pickup) through the guest host's online
 * checkout with whatever session the request context carries.
 */
export async function placeOnlineOrder(
  request: APIRequestContext,
  origin: string,
  seed: StoreSeed,
  opts: { name: string; phone: string; item?: string },
): Promise<PlacedTestOrder> {
  const itemKey = opts.item ?? 'chai';
  const send = () => request.post(`${origin}/api/v1/order-online/${seed.slug}/checkout`, {
    headers: { origin, 'content-type': 'application/json', 'x-device-id': `e2e-${randomUUID()}` },
    data: {
      customerName: opts.name,
      customerPhone: opts.phone,
      orderType: 'takeaway',
      paymentMethod: 'cash',
      idempotencyKey: randomUUID(),
      items: [
        {
          menuItemId: seed.items[itemKey],
          name: itemKey === 'chai' ? 'Masala chai' : itemKey,
          basePrice: itemKey === 'chai' ? 60 : 0,
          quantity: 2,
        },
      ],
    },
  });
  let res = await send();
  // The checkout is throttled per address (one every few seconds): wait it out once.
  if (res.status() === 429) {
    const wait = Number(res.headers()['retry-after'] ?? '6');
    await new Promise((r) => setTimeout(r, (Math.min(wait, 15) + 1) * 1000));
    res = await send();
  }
  const body = (await res.json()) as Record<string, unknown>;
  expect(res.status(), JSON.stringify(body)).toBeLessThan(300);
  const order = (body.order ?? body) as Record<string, unknown>;
  const token = String(body.trackingToken ?? order.trackingToken ?? '');
  expect(token).not.toBe('');
  return { orderId: String(order.id ?? body.orderId ?? ''), trackingToken: token };
}

/** Mark an order completed (test setup for "Order again"; pos_test only). */
export async function completeOrder(orderId: string): Promise<void> {
  await db((c) =>
    c.query("update orders set status = 'completed', payment_status = 'paid' where id = $1", [orderId]),
  );
}
