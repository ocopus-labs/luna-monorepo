import { apiSession, member, type Call } from './catalog-fixtures';
import { seatTable, storeOwner, tableAt, type StoreSeed } from './store-fixtures';
import { businessOnPro } from './billing-fixtures';

/**
 * The simplified table-QR flow (qr-ordering-simple-brief): a store with QR
 * ordering on, UPI set up (so the tracker offers "Pay by UPI" once an order
 * is accepted), a seated table, and a STAFF member who accepts and rejects
 * QR orders (BE-QR-04). Everything goes through the real API.
 */
export interface QrSimpleSeed extends StoreSeed {
  staff: { email: string; name: string; call: Call };
}

export async function qrSimpleStore(tag: string, name = 'Apla Kitchen'): Promise<QrSimpleSeed> {
  const seed = await storeOwner(tag, name);
  const biz = `/api/v1/business/${seed.host.business.id}`;
  await seed.host.call('PUT', `${biz}/qr/settings`, {
    enabled: true,
    vpa: 'aplakitchen@okhdfcbank',
    merchantName: name,
  });
  await seatTable(seed, tableAt(seed).id);
  // Pro, so Team fits beside tables and QR ordering; `member` turns it on
  // through the API (which also refreshes the access cache).
  await businessOnPro(seed.host.business.id);
  const staff = await member(seed.host, `${tag}-staff`, 'staff');
  return { ...seed, staff: { ...staff, call: await apiSession(staff.email) } };
}

const base = (seed: StoreSeed) => `/api/v1/business/${seed.host.business.id}`;

/** Staff take the payment at the end (cash at the counter), as for any table. */
export async function payAtCounter(call: Call, seed: StoreSeed, orderId: string, amount: number): Promise<void> {
  await call('POST', `${base(seed)}/payments`, {
    orderId,
    amount,
    method: 'cash',
    cashReceived: amount,
    idempotencyKey: `qr-simple-${crypto.randomUUID()}`,
  });
}

export async function moveOrder(call: Call, seed: StoreSeed, orderId: string, status: string): Promise<void> {
  await call('PATCH', `${base(seed)}/orders/${orderId}/status`, { status });
}

export async function orderOf(
  call: Call,
  seed: StoreSeed,
  orderId: string,
): Promise<{ status: string; paymentStatus: string; total: number }> {
  const r = await call<{ order?: Record<string, unknown> } & Record<string, unknown>>(
    'GET',
    `${base(seed)}/orders/${orderId}`,
  );
  const o = (r.order ?? r) as { status: string; paymentStatus: string; pricing: { total: number } };
  return { status: o.status, paymentStatus: o.paymentStatus, total: Number(o.pricing.total) };
}

/** The order id behind a tracking token, from the public tracker. */
export async function trackedOrderId(apiUrl: string, token: string): Promise<string> {
  const res = await fetch(`${apiUrl}/api/v1/public/order/track/${token}`);
  const body = (await res.json()) as { order: { id: string } };
  return body.order.id;
}
