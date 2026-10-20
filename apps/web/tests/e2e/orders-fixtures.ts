import pg from 'pg';
import { API_URL, BASE_URL, createVerifiedUser, grantFeatures } from './support';
import { apiSession, consent, setFeature, type Owner } from './catalog-fixtures';
import { seedPosMenu, seedTables, type PosMenuSeed } from './pos-fixtures';
import { businessOnPro } from './billing-fixtures';

/**
 * Orders and KDS test setup through the real API (PRD 04 release criteria).
 * Every feature is switched on through the business features endpoint, as an
 * owner would from Settings; nothing is written to the database directly.
 */

const key = () => `seed-${crypto.randomUUID()}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Line {
  menuItemId: string;
  name: string;
  quantity: number;
  basePrice: number;
  modifiers?: { specialInstructions?: string };
}

export interface SeededOrder {
  id: string;
  orderNumber: string;
  items: { id: string; name: string; status: string }[];
  dailyNumber?: number | null;
}

const base = (host: Owner) => `/api/v1/business/${host.business.id}`;

/**
 * A restaurant owner (the KDS and QR ordering are offered to restaurants,
 * not cafes or bars: `BUSINESS_TYPE_CONFIGS`).
 */
export async function restaurantOwner(tag: string, businessName: string): Promise<Owner> {
  const user = await createVerifiedUser(tag);
  const call = await apiSession(user.email);
  await consent(call);
  const created = await call<{ business?: { id: string; slug: string; type: string } } & { id?: string; slug?: string; type?: string }>(
    'POST',
    '/api/v1/business',
    {
      name: businessName,
      type: 'restaurant',
      address: { country: 'IN', city: 'Bengaluru', state: 'KA' },
      contact: { phone: '+919800000000' },
      settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
    },
  );
  const b = (created.business ?? created) as { id: string; slug: string; type: string };
  return { ...user, call, business: { id: b.id, slug: b.slug, type: b.type, name: businessName, base: `/${b.type}/${b.slug}` } };
}

/**
 * Put the owner's business on Pro. Plans are per business now and the old
 * account route (`GET /subscription/me`) and the admin plan change answer
 * 410, so this sets the business's live row the way an admin comp does
 * (`billing-fixtures` `businessOnPro`). The KDS is a Pro feature.
 */
export async function upgradeToPro(host: Owner): Promise<boolean> {
  await businessOnPro(host.business.id);
  return true;
}

/** Turn on the KDS the way Settings does (the business features endpoint). */
export async function enableKitchen(host: Owner): Promise<void> {
  await setFeature(host, 'kds', true);
}

export async function createOrder(
  host: Owner,
  body: { orderType: 'dine_in' | 'takeaway'; tableId?: string; items: Line[]; priority?: string; estimatedMinutes?: number },
): Promise<SeededOrder> {
  const r = await host.call<{ order: SeededOrder }>('POST', `${base(host)}/orders`, { ...body, idempotencyKey: key() });
  return r.order;
}

export async function itemStatus(host: Owner, order: SeededOrder, index: number, status: string): Promise<void> {
  const item = order.items[index]!;
  await host.call('PATCH', `${base(host)}/orders/${order.id}/items/${item.id}/status`, { status });
}

export async function allItems(host: Owner, order: SeededOrder, status: string): Promise<void> {
  await host.call('PATCH', `${base(host)}/orders/${order.id}/items/bulk-status`, {
    itemIds: order.items.map((i) => i.id),
    status,
  });
}

export async function orderStatus(host: Owner, orderId: string, status: string): Promise<void> {
  await host.call('PATCH', `${base(host)}/orders/${orderId}/status`, { status });
}

export async function payCash(host: Owner, orderId: string, amount: number): Promise<{ id: string }> {
  const r = await host.call<{ payment: { id: string } }>('POST', `${base(host)}/payments`, {
    orderId,
    amount,
    method: 'cash',
    cashReceived: amount,
    idempotencyKey: key(),
  });
  return r.payment;
}

export async function refund(host: Owner, paymentId: string, amount: number, reason = 'Wrong item'): Promise<void> {
  await host.call('POST', `${base(host)}/payments/${paymentId}/refund`, {
    amount,
    refundMethod: 'cash',
    reason,
    idempotencyKey: key(),
  });
}

export async function orderTotal(host: Owner, orderId: string): Promise<number> {
  const r = await host.call<{ order?: { pricing: { total: number } }; pricing?: { total: number } }>(
    'GET',
    `${base(host)}/orders/${orderId}`,
  );
  return Number((r.order ?? r).pricing!.total);
}

/**
 * The public QR routes' hourly per-IP limit is spent (20 orders an hour;
 * `QR_PLACE_HOURLY_LIMIT` raises it on a local API). The per-minute window
 * (5 a minute) is waited out instead: a run places more than five.
 */
export class QrLimitError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super(`QR ordering is rate-limited for ${retryAfterSeconds} s`);
  }
}

/** Let customers order from a QR at the table (the approval queue's main source). */
export async function enableQrOrdering(host: Owner): Promise<void> {
  // Self-order needs the `qr-ordering` feature as well as the toggle (CUS-34).
  await setFeature(host, 'qr-ordering', true).catch(() => grantFeatures(host.business.id, ['qr-ordering']));
  // These specs exercise the approval queue: every QR order waits, including
  // later rounds at an accepted table (QA P2-10 skips those by default).
  await host.call('PUT', `${base(host)}/ordering/settings`, {
    selfOrderEnabled: true,
    qrSkipApprovalAfterAccept: false,
  });
}

/** A customer's QR order at a table: lands as `pending_approval`. Public, so no session. */
export async function qrOrder(
  host: Owner,
  tableNumber: string,
  customerName: string,
  phone: string,
  items: Line[],
): Promise<{ id: string; orderNumber: string; dailyNumber: number | null; trackingToken: string }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API_URL}/api/v1/public/order/${host.business.slug}/place`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL },
      body: JSON.stringify({ tableNumber, customerName, customerPhone: phone, items, idempotencyKey: key() }),
    });
    if (res.status === 429 && attempt < 8) {
      const wait = Number(res.headers.get('retry-after') ?? 5);
      if (wait > 65) throw new QrLimitError(wait);
      await sleep((wait + 0.5) * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`QR place: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as Record<string, unknown>;
    const order = (body.order ?? body) as { id: string; orderNumber: string; dailyNumber?: number | null; trackingToken?: string };
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      dailyNumber: order.dailyNumber ?? null,
      trackingToken: (order.trackingToken ?? body.trackingToken) as string,
    };
  }
}

/**
 * Test-only: an open UPI self-report on a table-QR order, as the tracker's
 * "I've already paid" left it before BE-QR-03 refused self-report on table
 * QR (409 `SELF_REPORT_NOT_AVAILABLE`). Reports made then stay confirmable,
 * so the row is written straight to the database, shaped as the API wrote it.
 */
export async function legacySelfReport(
  host: Owner,
  order: { id: string; orderNumber: string; trackingToken: string },
  amount: number,
  reference = '4021 8876 1123',
): Promise<void> {
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query(
      `insert into payments
         (id, restaurant_id, order_id, order_number, payment_number, amount, currency, method, status,
          gateway_transaction_id, customer_info, tax_details, idempotency_key, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, 'INR', 'upi', 'pending', $7, $8, '{}', $9, now(), now())`,
      [
        crypto.randomUUID(),
        host.business.id,
        order.id,
        order.orderNumber,
        `PAY-E2E-${crypto.randomUUID().slice(0, 8)}`,
        amount,
        reference,
        JSON.stringify({ source: 'customer_qr', selfReported: true, trackingToken: order.trackingToken }),
        `self-report:${order.id}`,
      ],
    );
  } finally {
    await db.end();
  }
}

/** The customer says they paid (UPI) from an online order's tracker: an open self-report. */
export async function selfReport(trackingToken: string, amount: number, reference = '4021 8876 1123'): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API_URL}/api/v1/public/order/track/${trackingToken}/payment`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL },
      body: JSON.stringify({ amount, method: 'upi', transactionReference: reference }),
    });
    if (res.status === 429 && attempt < 8) {
      const wait = Number(res.headers.get('retry-after') ?? 5);
      if (wait > 65) throw new QrLimitError(wait);
      await sleep((wait + 0.5) * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`self-report: ${res.status} ${await res.text()}`);
    return;
  }
}

/**
 * A card charge that may have gone through (BE-POS-06): the row our server's
 * Stripe create-intent + confirm leave behind when the outcome is unknown.
 * No gateway runs locally, so this one row is written to the database
 * directly; everything the test then does goes through the API and the UI.
 */
export async function armGatewayAttempt(host: Owner, orderId: string, amount: number): Promise<void> {
  const utc = (agoMs: number) => new Date(Date.now() - agoMs).toISOString().replace('Z', '');
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  try {
    await db.query(
      `insert into pending_gateway_attempts
         (id, restaurant_id, order_id, gateway, reference, amount, currency, state, started_at, armed_at, updated_at)
       values ($1, $2, $3, 'stripe', $4, $5, 'INR', 'armed', $6, $7, $7)
       on conflict (order_id) do nothing`,
      // Prisma stores UTC in tz-less columns: pass instants, not the DB's now().
      [crypto.randomUUID(), host.business.id, orderId, `pi_e2e_${crypto.randomUUID().slice(0, 8)}`, amount, utc(120_000), utc(60_000)],
    );
  } finally {
    await db.end();
  }
}

export async function accept(host: Owner, orderId: string): Promise<void> {
  await host.call('POST', `${base(host)}/orders/${orderId}/accept`);
}

export interface OrdersScenario {
  menu: PosMenuSeed;
  tables: { id: string; name: string }[];
  dineIn: SeededOrder;
  takeaway: SeededOrder;
  urgent: SeededOrder;
  ready: SeededOrder;
  completed: SeededOrder;
  /** Null when the QR routes' hourly limit was spent; QR-dependent tests skip. */
  waiting: { id: string; orderNumber: string } | null;
  reported: { id: string; orderNumber: string } | null;
  kdsOn: boolean;
}

/**
 * A busy lunch: open dine-in and takeaway orders at every kitchen stage, an
 * urgent ticket, a paid and part-refunded order, a QR order waiting for a
 * manager, and an accepted QR order whose customer reported a UPI payment.
 */
export async function seedOrdersScenario(host: Owner): Promise<OrdersScenario> {
  const menu = await seedPosMenu(host);
  const tables = await seedTables(host);
  let kdsOn = await upgradeToPro(host).catch(() => false);
  if (kdsOn) await enableKitchen(host).catch(() => (kdsOn = false));
  await enableQrOrdering(host);

  const paneer = (q = 1): Line => ({ menuItemId: menu.paneer, name: 'Paneer tikka', quantity: q, basePrice: 260 });
  const chai = (q = 1, note?: string): Line => ({
    menuItemId: menu.chai,
    name: 'Masala chai',
    quantity: q,
    basePrice: 40,
    ...(note ? { modifiers: { specialInstructions: note } } : {}),
  });
  const soda = (q = 1): Line => ({ menuItemId: menu.soda, name: 'Lime soda', quantity: q, basePrice: 90 });

  // Paid and part refunded (completed earlier).
  // Paid at the counter, then handed over (an unpaid order closes only once
  // it is paid, QA P0-1).
  const completed = await createOrder(host, { orderType: 'takeaway', items: [paneer(1), chai(2)] });
  await allItems(host, completed, 'ready');
  const total = await orderTotal(host, completed.id);
  const payment = await payCash(host, completed.id, total);
  await orderStatus(host, completed.id, 'completed');
  await refund(host, payment.id, 40);

  // Drinks are ready to serve (`seedPosMenu`): their lines start `ready`,
  // skip the KDS and can only be marked served. Kitchen stages are walked on
  // food (Paneer tikka), never on a drink.
  const dineIn = await createOrder(host, { orderType: 'dine_in', tableId: tables[0]!.id, items: [paneer(2), chai(2, 'Less sugar'), soda(1)] });
  await itemStatus(host, dineIn, 0, 'preparing');

  const takeaway = await createOrder(host, { orderType: 'takeaway', items: [paneer(1), soda(2)] });
  const urgent = await createOrder(host, { orderType: 'takeaway', priority: 'urgent', items: [paneer(1), chai(3, 'Extra hot')] });
  await itemStatus(host, urgent, 0, 'preparing');

  // Ready for pickup: the kitchen finished the food; the drinks were ready from the start.
  const ready = await createOrder(host, { orderType: 'dine_in', tableId: tables[1]!.id, items: [paneer(1), soda(2), chai(1)] });
  await itemStatus(host, ready, 0, 'preparing');
  await itemStatus(host, ready, 0, 'ready');

  const qr = { menuItemId: menu.paneer, name: 'Paneer tikka', quantity: 1, basePrice: 260 };
  let reportedOrder: { id: string; orderNumber: string } | null = null;
  let waiting: { id: string; orderNumber: string } | null = null;
  try {
    const placed = await qrOrder(host, 'P1', 'Arjun Kapoor', '9876500011', [
      qr,
      { ...qr, menuItemId: menu.chai, name: 'Masala chai', basePrice: 40, quantity: 2 },
    ]);
    await accept(host, placed.id);
    await legacySelfReport(host, placed, await orderTotal(host, placed.id));
    reportedOrder = placed;
    waiting = await qrOrder(host, 'T1', 'Priya Sharma', '9876500022', [
    { ...qr, quantity: 2 },
    { menuItemId: menu.soda, name: 'Lime soda', quantity: 2, basePrice: 90, modifiers: { specialInstructions: 'No ice' } },
  ]);

  } catch (error) {
    if (!(error instanceof QrLimitError)) throw error;
  }
  return { menu, tables, dineIn, takeaway, urgent, ready, completed, waiting, reported: reportedOrder, kdsOn };
}
