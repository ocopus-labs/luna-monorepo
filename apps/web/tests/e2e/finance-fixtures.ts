import pg from 'pg';
import type { Call, Owner } from './catalog-fixtures';
import { createOrder, orderTotal } from './orders-fixtures';

/**
 * Finance phase A setup through the real API (finance-brief §8.3): a small
 * menu, sales paid by method, cash through the drawer, refunds. Payments
 * the API stamps "now"; back-dating (yesterday's sale, history) is a
 * test-only database write.
 */

const key = () => `seed-${crypto.randomUUID()}`;
export const fin = (host: Owner) => `/api/v1/business/${host.business.id}`;

async function db<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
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

export interface FinanceMenu {
  thali: string;
  paneer: string;
  chai: string;
  lassi: string;
}

export async function seedFinanceMenu(host: Owner): Promise<FinanceMenu> {
  const base = `${fin(host)}/menu`;
  const post = async (path: string, body: unknown) => {
    const r = await host.call<Record<string, { id: string } | string>>(
      'POST',
      `${base}${path}`,
      body,
    );
    const v = (r.item ?? r.category ?? r.id) as { id: string } | string;
    return typeof v === 'string' ? v : v.id;
  };
  const mains = await post('/categories', { name: 'Mains', requiresKitchen: false });
  const drinks = await post('/categories', { name: 'Drinks', requiresKitchen: false });
  return {
    thali: await post('/items', {
      name: 'Veg thali',
      price: 280,
      categoryId: mains,
      isVegetarian: true,
    }),
    paneer: await post('/items', {
      name: 'Paneer tikka',
      price: 260,
      categoryId: mains,
      isVegetarian: true,
    }),
    chai: await post('/items', {
      name: 'Masala chai',
      price: 40,
      categoryId: drinks,
      isVegetarian: true,
    }),
    lassi: await post('/items', {
      name: 'Sweet lassi',
      price: 90,
      categoryId: drinks,
      isVegetarian: true,
    }),
  };
}

export type Method = 'cash' | 'upi' | 'card' | 'wallet' | 'net_banking' | 'other';

/** One takeaway order, paid in full with `method` by `as` (default the owner). */
export async function sale(
  host: Owner,
  menuItemId: string,
  name: string,
  price: number,
  method: Method,
  options: { quantity?: number; as?: Call } = {},
): Promise<{ orderId: string; paymentId: string; total: number }> {
  const quantity = options.quantity ?? 1;
  const order = await createOrder(host, {
    orderType: 'takeaway',
    items: [{ menuItemId, name, quantity, basePrice: price }],
  });
  const total = await orderTotal(host, order.id);
  const call = options.as ?? host.call;
  const r = await call<{ payment: { id: string } }>('POST', `${fin(host)}/payments`, {
    orderId: order.id,
    amount: total,
    method,
    ...(method === 'cash' ? { cashReceived: total } : {}),
    ...(method === 'upi' || method === 'card'
      ? { transactionReference: `REF${Math.floor(Math.random() * 1e8)}` }
      : {}),
    idempotencyKey: key(),
  });
  return { orderId: order.id, paymentId: r.payment.id, total };
}

/** A split sale: `cash` in cash, the rest by card. */
export async function splitSale(
  host: Owner,
  menuItemId: string,
  name: string,
  price: number,
  cash: number,
): Promise<{ orderId: string; total: number }> {
  const order = await createOrder(host, {
    orderType: 'takeaway',
    items: [{ menuItemId, name, quantity: 1, basePrice: price }],
  });
  const total = await orderTotal(host, order.id);
  await host.call('POST', `${fin(host)}/payments/split`, {
    orderId: order.id,
    idempotencyKey: key(),
    payments: [
      { amount: cash, method: 'cash', cashReceived: cash },
      { amount: Math.round((total - cash) * 100) / 100, method: 'card' },
    ],
  });
  return { orderId: order.id, total };
}

export async function refundPayment(
  host: Owner,
  paymentId: string,
  amount: number,
  refundMethod: Method = 'cash',
  reason = 'Item sent back',
): Promise<void> {
  await host.call('POST', `${fin(host)}/payments/${paymentId}/refund`, {
    amount,
    refundMethod,
    reason,
    idempotencyKey: key(),
  });
}

export async function openDrawer(
  call: Call,
  host: Owner,
  openingAmount: number,
): Promise<{ id: string }> {
  const r = await call<{ session: { id: string } }>('POST', `${fin(host)}/cash-drawer/open`, {
    openingAmount,
  });
  return r.session;
}

export async function closeDrawerApi(
  call: Call,
  host: Owner,
  actualAmount: number,
  notes?: string,
): Promise<void> {
  await call('POST', `${fin(host)}/cash-drawer/close`, {
    actualAmount,
    ...(notes ? { notes } : {}),
  });
}

/** Test-only: move a payment (and its order) to another instant. */
export async function backdatePayment(paymentId: string, at: Date): Promise<void> {
  await db(async (c) => {
    await c.query('update payments set created_at = $2, processed_at = $2 where id = $1', [
      paymentId,
      at.toISOString(),
    ]);
  });
}

/** Test-only: a pending gateway refund on a payment (the outcome-unknown state, BE-FIN-09). */
export async function seedPendingGatewayRefund(
  host: Owner,
  paymentId: string,
  amount: number,
  userId: string,
): Promise<void> {
  await db((c) =>
    c.query(
      `insert into refunds (id, payment_id, restaurant_id, amount, reason, method, refunded_by, status, gateway, idempotency_key, refunded_at, created_at, updated_at)
       values (gen_random_uuid()::text, $1, $2, $3, 'Customer cancelled', 'upi', $4, 'pending', 'razorpay', $5, timezone('utc', now()), timezone('utc', now()), timezone('utc', now()))`,
      [paymentId, host.business.id, amount, userId, `refund:${paymentId}:9`],
    ),
  );
}

/** Test-only: a failed gateway refund row, for the payment sheet. */
export async function seedFailedRefund(
  host: Owner,
  paymentId: string,
  amount: number,
  userId: string,
): Promise<void> {
  await db((c) =>
    c.query(
      `insert into refunds (id, payment_id, restaurant_id, amount, reason, method, refunded_by, status, gateway, failure_reason, refunded_at, created_at, updated_at)
       values (gen_random_uuid()::text, $1, $2, $3, '', 'upi', $4, 'failed', 'razorpay', 'Refund amount exceeds the captured amount', timezone('utc', now()) - interval '20 minutes', now(), now())`,
      [paymentId, host.business.id, amount, userId],
    ),
  );
}

/** Test-only: a closed drawer session in the past, for history. */
export async function seedClosedSession(
  host: Owner,
  s: {
    openedBy: string;
    closedBy: string;
    openedAt: Date;
    closedAt: Date;
    opening: number;
    expected: number;
    actual: number;
    notes?: string;
  },
): Promise<void> {
  await db((c) =>
    c.query(
      `insert into cash_drawer_sessions (id, restaurant_id, opened_by_id, closed_by_id, status, opening_amount, expected_amount, actual_amount, difference, notes, opened_at, closed_at, created_at, updated_at)
       values (gen_random_uuid()::text, $1, $2, $3, 'closed', $4, $5, $6, $7, $8, $9, $10, timezone('utc', now()), timezone('utc', now()))`,
      [
        host.business.id,
        s.openedBy,
        s.closedBy,
        s.opening,
        s.expected,
        s.actual,
        Math.round((s.actual - s.expected) * 100) / 100,
        s.notes ?? null,
        s.openedAt.toISOString(),
        s.closedAt.toISOString(),
      ],
    ),
  );
}
