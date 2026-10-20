import pg from 'pg';
import type { Owner } from './catalog-fixtures';
import { fin } from './finance-fixtures';

/**
 * Finance phase C setup through the real API (finance-brief §8.3): a
 * GST-registered business (India GST, 10 % service charge), a menu with a 5 %
 * food line and an 18 % drink line, sales with and without a discount, a
 * registered (B2B) buyer, refunds. Moving a sale into last month is a
 * test-only database write (the API stamps "now").
 */

const key = () => `seed-${crypto.randomUUID()}`;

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

/** A valid Karnataka GSTIN (passes the checksum). */
export const BUSINESS_GSTIN = '29AAPFU0939F1ZR';
export const BUYER_GSTIN = '29AAACR5055K1Z3';

export async function registerForGst(host: Owner, serviceCharge = 10): Promise<void> {
  await host.call('PATCH', `${fin(host)}/settings`, { serviceCharge });
  await host.call('PUT', `${fin(host)}/tax/settings`, {
    enabled: true,
    regime: 'gst_india',
    registrationNumber: BUSINESS_GSTIN,
    legalName: 'Masala Junction Foods LLP',
    regionCode: '29',
    regionName: 'Karnataka',
    defaultTaxRate: 5,
    invoicePrefix: 'MJ',
    financialYearStart: 4,
    gstConfig: { placeOfSupply: '29', compositionScheme: false },
  });
}

export interface GstMenu {
  thali: string;
  biryani: string;
  cola: string;
}

export async function seedGstMenu(host: Owner): Promise<GstMenu> {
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
      taxCode: '996331',
      customTaxRate: 5,
    }),
    biryani: await post('/items', {
      name: 'Hyderabadi biryani',
      price: 360,
      categoryId: mains,
      taxCode: '996331',
      customTaxRate: 5,
    }),
    cola: await post('/items', {
      name: 'Cola (bottled)',
      price: 60,
      categoryId: drinks,
      isVegetarian: true,
      taxCode: '2202',
      customTaxRate: 18,
    }),
  };
}

export interface Line {
  menuItemId: string;
  name: string;
  quantity: number;
  basePrice: number;
}

/** One order (takeaway unless asked) paid in full by UPI; optional discount and buyer. */
export async function gstSale(
  host: Owner,
  items: Line[],
  options: {
    discount?: { type: 'fixed' | 'percentage'; value: number };
    customerId?: string;
    /** QA P0-4: only a dine-in bill carries the service charge. */
    orderType?: 'takeaway' | 'dine_in';
  } = {},
): Promise<{ orderId: string; paymentId: string; total: number; pricing: Record<string, number> }> {
  const r = await host.call<{ order: { id: string } }>('POST', `${fin(host)}/orders`, {
    orderType: options.orderType ?? 'takeaway',
    items,
    ...(options.discount ? { discount: options.discount } : {}),
    ...(options.customerId ? { customerId: options.customerId } : {}),
    idempotencyKey: key(),
  });
  const o = await host.call<{ order?: { pricing: Record<string, number> } }>(
    'GET',
    `${fin(host)}/orders/${r.order.id}`,
  );
  const pricing = (o.order ?? (o as unknown as { pricing: Record<string, number> })).pricing;
  const total = Number(pricing.total);
  let paymentId: string;
  try {
    const p = await host.call<{ payment: { id: string } }>('POST', `${fin(host)}/payments`, {
      orderId: r.order.id,
      amount: total,
      method: 'upi',
      transactionReference: `UPI${Math.floor(Math.random() * 1e9)}`,
      idempotencyKey: key(),
    });
    paymentId = p.payment.id;
  } catch (error) {
    // A retried POST that the API already recorded: read the payment back.
    if (!String(error).includes('409')) throw error;
    const list = await host.call<{ payments: { id: string }[] }>(
      'GET',
      `${fin(host)}/payments/order/${r.order.id}`,
    );
    const found = list.payments[0];
    if (!found) throw error;
    paymentId = found.id;
  }
  return { orderId: r.order.id, paymentId, total, pricing };
}

export async function registeredBuyer(host: Owner, name: string): Promise<string> {
  const r = await host.call<{ customer: { id: string } } & { id?: string }>(
    'POST',
    `${fin(host)}/customers`,
    {
      name,
      phone: `9${Math.floor(100000000 + Math.random() * 899999999)}`,
      taxId: BUYER_GSTIN,
    },
  );
  return r.customer?.id ?? r.id ?? '';
}

export async function refundUpi(host: Owner, paymentId: string, amount: number): Promise<void> {
  await host.call('POST', `${fin(host)}/payments/${paymentId}/refund`, {
    amount,
    refundMethod: 'cash',
    reason: 'Order sent back',
    idempotencyKey: key(),
  });
}

/** Test-only: move a sale (order, its invoice date and payment) to `at`. */
export async function backdateSale(orderId: string, paymentId: string, at: Date): Promise<void> {
  await db(async (c) => {
    await c.query('update orders set created_at = $2, invoiced_at = $2 where id = $1', [
      orderId,
      at.toISOString(),
    ]);
    await c.query('update payments set created_at = $2, processed_at = $2 where id = $1', [
      paymentId,
      at.toISOString(),
    ]);
  });
}

/** The business-timezone (IST) date key `days` from today. */
export const istKey = (days = 0) => {
  const now = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
};

/** Noon IST on the 15th of last month, as an instant. */
export function lastMonthNoon(): Date {
  const [y, m] = istKey().split('-').map(Number) as [number, number];
  const prev = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
  return new Date(`${prev.y}-${String(prev.m).padStart(2, '0')}-15T06:30:00Z`);
}
