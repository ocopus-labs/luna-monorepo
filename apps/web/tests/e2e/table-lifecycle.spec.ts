import { expect, test, type Page } from '@playwright/test';
import { API_URL, BASE_URL, callOf, orderName, passConsent, signIn } from './support';
import { apiSession, member, setFeature, type Call, type Owner } from './catalog-fixtures';
import { enableKitchen, restaurantOwner, upgradeToPro, type Line } from './orders-fixtures';
import { seedPosMenu, type PosMenuSeed } from './pos-fixtures';
import { istClock } from './tables-fixtures';

/**
 * QA fix PR 1 (2026-10-20 role-play audit, tmp-inv/qa-audit/REPORT.md): the
 * table and order lifecycle. "Kitchen done" (the KDS Complete, `serving`) is
 * not "closed": an unpaid bill stays open and payable on the till and keeps
 * its table until it is paid (or a manager closes it unpaid). Every scenario
 * runs through the real API on its own tables; two drive the UI (the KDS
 * Complete, the till's walk-in / booking choice).
 *
 *   P0-1 dine-in through KDS Complete → still occupied + payable → pay → frees
 *   P1-1 a freed table under a booking later today goes back to reserved
 *   P1-2 move / merge with two orders on a table
 *   P1-3 the floor tile's running bill sums every open bill
 *   P1-4 STAFF can't end a session with an unpaid bill; a manager confirms
 *   P1-5 recalling a closed order re-seats its table
 *   P1-6 a walk-in on a table booked for now asks staff (API and till)
 *   P1-10 a second round on a cooking order stays one bill
 *   P2-5/P2-6/P3-6 QR table and online pay-at-pickup trackers, by-table
 */

const key = () => `life-${crypto.randomUUID()}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Seed {
  host: Owner;
  staff: Call;
  menu: PosMenuSeed;
  tables: Record<string, string>;
  kds: boolean;
}

let seed: Seed;
const biz = () => `/api/v1/business/${seed.host.business.id}`;

type ApiOrder = {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  balanceDue: string | number;
  tableId: string | null;
  pricing: { total: number };
  items: { id: string; status: string }[];
  timestamps: Record<string, unknown>;
};
type ApiTable = {
  id: string;
  status: string;
  currentSession: { orderId?: string; currentTotal?: number | null; openOrderCount?: number } | null;
};

const paneer = (quantity = 1): Line => ({
  menuItemId: seed.menu.paneer,
  name: 'Paneer tikka',
  quantity,
  basePrice: 260,
});

async function dineIn(tableId: string, extra: Record<string, unknown> = {}, call: Call = seed.host.call) {
  const r = await call<{ order: ApiOrder }>('POST', `${biz()}/orders`, {
    orderType: 'dine_in',
    tableId,
    items: [paneer(1)],
    idempotencyKey: key(),
    ...extra,
  });
  return r.order;
}
async function orderOf(id: string): Promise<ApiOrder> {
  const r = await seed.host.call<{ order?: ApiOrder } & ApiOrder>('GET', `${biz()}/orders/${id}`);
  return r.order ?? r;
}
async function tableOf(id: string): Promise<ApiTable> {
  const r = await seed.host.call<{ tables: ApiTable[] }>('GET', `${biz()}/tables`);
  const t = r.tables.find((x) => x.id === id);
  if (!t) throw new Error(`no table ${id}`);
  return t;
}
async function status(id: string, body: Record<string, unknown>, call: Call = seed.host.call) {
  return call<{ order: ApiOrder }>('PATCH', `${biz()}/orders/${id}/status`, body);
}
async function pay(id: string, amount?: number) {
  const total = amount ?? Number((await orderOf(id)).balanceDue);
  await seed.host.call('POST', `${biz()}/payments`, {
    orderId: id,
    amount: total,
    method: 'cash',
    cashReceived: total,
    idempotencyKey: key(),
  });
}
/** Raw call: the status and the parsed body, never throwing. */
async function raw(call: Call, method: string, path: string, body?: unknown) {
  return call(method, path, body).then(
    (b: unknown) => ({ status: 200, body: b as Record<string, unknown> }),
    (e: Error) => {
      const m = /:\s*(\d{3})\s+(.*)$/s.exec(e.message);
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(m?.[2] ?? '{}');
      } catch {
        /* text */
      }
      return { status: Number(m?.[1] ?? 0), body: parsed };
    },
  );
}
/** The settle-close runs right after the payment commits; give it a moment. */
async function eventually<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 10_000): Promise<T> {
  const until = Date.now() + ms;
  let v = await read();
  while (!ok(v) && Date.now() < until) {
    await sleep(250);
    v = await read();
  }
  return v;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  const host = await restaurantOwner('life', 'Lifecycle Kitchen');
  await setFeature(host, 'tables', true);
  await setFeature(host, 'reservations', true).catch(() => undefined);
  const menu = await seedPosMenu(host);
  let kds = await upgradeToPro(host).catch(() => false);
  if (kds) await enableKitchen(host).catch(() => (kds = false));
  const tables: Record<string, string> = {};
  for (const n of ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10', 'L11', 'L12']) {
    const r = await host.call<{ table?: { id: string }; id?: string }>('POST', `/api/v1/business/${host.business.id}/tables`, {
      tableNumber: n,
      displayName: `Table ${n}`,
      capacity: 4,
      position: { x: 0, y: 0, section: 'Inside' },
    });
    tables[n] = r.table?.id ?? (r.id as string);
  }
  const staffUser = await member(host, 'life-staff', 'staff');
  seed = { host, staff: await apiSession(staffUser.email), menu, tables, kds };
});

test('P0-1: KDS Complete keeps an unpaid dine-in open and its table held; paying closes both', async () => {
  const t = seed.tables.L1!;
  const order = await dineIn(t);
  // The KDS Complete: kitchen done.
  const done = await status(order.id, { status: 'serving' }, seed.staff);
  expect(done.order.status).toBe('serving');
  expect((await orderOf(order.id)).items.every((i) => i.status === 'served')).toBe(true);
  const held = await tableOf(t);
  expect(held.status).toBe('occupied');
  // Still on the till, payable: the active list is by money due.
  const active = await seed.host.call<{ orders: ApiOrder[] }>('GET', `${biz()}/orders/active`);
  expect(active.orders.find((o) => o.id === order.id)?.status).toBe('serving');
  // An older KDS sends `completed`: refused while unpaid and already served.
  const again = await raw(seed.staff, 'PATCH', `${biz()}/orders/${order.id}/status`, { status: 'completed' });
  expect(again.status).toBe(409);
  expect(again.body.code).toBe('ORDER_UNPAID');
  expect((await tableOf(t)).status).toBe('occupied');

  await pay(order.id);
  const closed = await eventually(() => orderOf(order.id), (o) => o.status === 'completed');
  expect(closed.status).toBe('completed');
  expect(closed.paymentStatus).toBe('paid');
  expect((await eventually(() => tableOf(t), (x) => x.status === 'available')).status).toBe('available');
});

test('P0-1: an older client completing an unpaid order still cooking gets kitchen done, not a close', async () => {
  const t = seed.tables.L2!;
  const order = await dineIn(t);
  const res = await status(order.id, { status: 'completed' }, seed.staff);
  expect(res.order.status).toBe('serving');
  expect((await tableOf(t)).status).toBe('occupied');
  // STAFF can't close it unpaid; a manager can, and the table frees.
  const staff = await raw(seed.staff, 'PATCH', `${biz()}/orders/${order.id}/status`, {
    status: 'completed',
    closeUnpaid: true,
  });
  expect(staff.status).toBe(403);
  expect(staff.body.code).toBe('ORDER_CLOSE_UNPAID_REQUIRES_MANAGER');
  const closed = await status(order.id, { status: 'completed', closeUnpaid: true });
  expect(closed.order.status).toBe('completed');
  expect(closed.order.paymentStatus).toBe('pending');
  expect((await tableOf(t)).status).toBe('available');
});

test('P1-10: a second round on a cooking order stays one bill; P1-3 the tile sums every open bill', async () => {
  const t = seed.tables.L3!;
  const first = await dineIn(t);
  await seed.host.call('PATCH', `${biz()}/orders/${first.id}/items/${first.items[0]!.id}/status`, {
    status: 'preparing',
  });
  const round = await seed.host.call<{ order: ApiOrder }>('POST', `${biz()}/orders/${first.id}/items`, {
    items: [paneer(2)],
  });
  expect(round.order.id).toBe(first.id);
  expect(round.order.status).toBe('preparing');
  expect(round.order.items).toHaveLength(2);
  // Kitchen done, then a round on the served order: back to the kitchen.
  await status(first.id, { status: 'serving' });
  const late = await seed.host.call<{ order: ApiOrder }>('POST', `${biz()}/orders/${first.id}/items`, {
    items: [paneer(1)],
  });
  expect(late.order.status).toBe('preparing');
  expect(late.order.items.at(-1)!.status).toBe('pending');

  // A second bill on the same table (another guest pays apart), part paid.
  const second = await dineIn(t);
  await pay(second.id, 100);
  const tile = await tableOf(t);
  const due = Number((await orderOf(first.id)).balanceDue) + Number((await orderOf(second.id)).balanceDue);
  expect(tile.currentSession?.openOrderCount).toBe(2);
  expect(tile.currentSession?.currentTotal).toBeCloseTo(due, 2);
  // STAFF see the table's running bill too (it is what the guest owes).
  const staffTiles = await seed.staff<{ tables: ApiTable[] }>('GET', `${biz()}/tables`);
  expect(staffTiles.tables.find((x) => x.id === t)?.currentSession?.currentTotal).toBeCloseTo(due, 2);
  // P3-6: by-table lists both open bills, whatever the kitchen says.
  const byTable = await seed.host.call<{ orders: ApiOrder[] }>('GET', `${biz()}/orders/by-table/${t}`);
  expect(byTable.orders.map((o) => o.id).sort()).toEqual([first.id, second.id].sort());
});

test('P1-2: moving one of two orders keeps the source seated; merging the last one in frees it', async () => {
  const src = seed.tables.L4!;
  const dst = seed.tables.L5!;
  const a = await dineIn(src);
  const b = await dineIn(src);
  await seed.host.call('POST', `${biz()}/orders/${a.id}/transfer`, { targetTableId: dst });
  const source = await tableOf(src);
  expect(source.status).toBe('occupied');
  expect(source.currentSession?.orderId).toBe(b.id);
  expect((await tableOf(dst)).status).toBe('occupied');
  // Merge the order left on the source into the moved one: the source frees.
  await seed.host.call('POST', `${biz()}/orders/${a.id}/merge`, { sourceOrderId: b.id });
  expect((await tableOf(src)).status).toBe('available');
  expect((await tableOf(dst)).status).toBe('occupied');
  expect((await orderOf(b.id)).status).toBe('cancelled');
});

test('P1-2: merging two rounds on one table keeps the table', async () => {
  const t = seed.tables.L6!;
  const a = await dineIn(t);
  const b = await dineIn(t);
  await seed.host.call('POST', `${biz()}/orders/${a.id}/merge`, { sourceOrderId: b.id });
  const tile = await tableOf(t);
  expect(tile.status).toBe('occupied');
  expect(tile.currentSession?.orderId).toBe(a.id);
});

test('P1-1: a walk-in on a table booked later today; when they leave it is reserved again', async () => {
  const t = seed.tables.L7!;
  const later = istClock(150);
  const booking = await seed.host.call<{ reservation?: { id: string }; id?: string }>('POST', `${biz()}/reservations`, {
    customerName: 'Neha Gupta',
    partySize: 2,
    reservationDate: later.date,
    reservationTime: later.time,
    tableId: t,
  });
  const bookingId = booking.reservation?.id ?? (booking.id as string);
  await seed.host.call('POST', `${biz()}/reservations/${bookingId}/confirm`).catch(() => undefined);
  await seed.host.call('PATCH', `${biz()}/tables/${t}/status`, { status: 'reserved' }).catch(() => undefined);
  // Not due for over an hour: no question, a walk-in.
  const order = await dineIn(t);
  expect((await tableOf(t)).status).toBe('occupied');
  await status(order.id, { status: 'serving' });
  await pay(order.id);
  expect((await eventually(() => tableOf(t), (x) => x.status !== 'occupied')).status).toBe('reserved');
});

test('P1-6: a walk-in on a table booked for now asks; walk_in leaves the booking, seat_booking seats it', async () => {
  const book = async (t: string, name: string) => {
    const now = istClock(0);
    const r = await seed.host.call<{ reservation?: { id: string }; id?: string }>('POST', `${biz()}/reservations`, {
      customerName: name,
      partySize: 4,
      reservationDate: now.date,
      reservationTime: now.time,
      tableId: t,
    });
    const id = r.reservation?.id ?? (r.id as string);
    await seed.host.call('POST', `${biz()}/reservations/${id}/confirm`).catch(() => undefined);
    await seed.host.call('PATCH', `${biz()}/tables/${t}/status`, { status: 'reserved' }).catch(() => undefined);
    return id;
  };
  const reservation = async (id: string) => {
    const r = await seed.host.call<{ reservation?: { status: string }; status?: string }>(
      'GET',
      `${biz()}/reservations/${id}`,
    );
    return (r.reservation ?? r).status;
  };

  const t1 = seed.tables.L8!;
  const priya = await book(t1, 'Priya Sharma');
  const ask = await raw(seed.staff, 'POST', `${biz()}/orders`, {
    orderType: 'dine_in',
    tableId: t1,
    items: [paneer(1)],
    idempotencyKey: key(),
  });
  expect(ask.status).toBe(409);
  expect(ask.body.code).toBe('TABLE_RESERVED_NOW');
  expect((ask.body.details as { reservation: { customerName: string } }).reservation.customerName).toBe(
    'Priya Sharma',
  );
  expect((await tableOf(t1)).status).toBe('reserved');
  await dineIn(t1, { tableChoice: 'walk_in' }, seed.staff);
  expect((await tableOf(t1)).status).toBe('occupied');
  expect(await reservation(priya)).toBe('confirmed');

  const t2 = seed.tables.L9!;
  const arjun = await book(t2, 'Arjun Kapoor');
  await dineIn(t2, { tableChoice: 'seat_booking' }, seed.staff);
  expect((await tableOf(t2)).status).toBe('occupied');
  expect(await eventually(() => reservation(arjun), (s) => s === 'seated')).toBe('seated');
});

test('P1-4: STAFF can not end a session with an unpaid bill; a manager confirms', async () => {
  const t = seed.tables.L10!;
  await dineIn(t);
  const staff = await raw(seed.staff, 'POST', `${biz()}/tables/${t}/session/end`, { confirmUnpaid: true });
  expect(staff.status).toBe(403);
  expect(staff.body.code).toBe('TABLE_SESSION_UNPAID_REQUIRES_MANAGER');
  const unconfirmed = await raw(seed.host.call, 'POST', `${biz()}/tables/${t}/session/end`, {});
  expect(unconfirmed.status).toBe(409);
  expect(unconfirmed.body.code).toBe('TABLE_SESSION_UNPAID');
  expect((await tableOf(t)).status).toBe('occupied');
  await seed.host.call('POST', `${biz()}/tables/${t}/session/end`, { confirmUnpaid: true });
  expect((await tableOf(t)).status).toBe('available');
});

test('P1-5: recalling a closed order re-seats its table; closing it again frees it', async () => {
  const t = seed.tables.L11!;
  const order = await dineIn(t);
  await pay(order.id);
  await status(order.id, { status: 'completed' });
  expect((await tableOf(t)).status).toBe('available');
  await seed.host.call('POST', `${biz()}/orders/${order.id}/recall`, { source: 'orders' });
  const back = await tableOf(t);
  expect(back.status).toBe('occupied');
  expect(back.currentSession?.orderId).toBe(order.id);
  await status(order.id, { status: 'completed' });
  expect((await tableOf(t)).status).toBe('available');
});

test('P2-5 / P2-6: a QR table order after kitchen done shows the table bill and stays payable', async ({ page }) => {
  await setFeature(seed.host, 'qr-ordering', true).catch(() => undefined);
  await seed.host.call('PUT', `${biz()}/ordering/settings`, { selfOrderEnabled: true });
  const t = seed.tables.L12!;
  // The party is seated and has a staff round already.
  const staffRound = await dineIn(t);
  const res = await fetch(`${API_URL}/api/v1/public/order/${seed.host.business.slug}/place`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({
      tableNumber: 'L12',
      customerName: 'Asha',
      customerPhone: '9876501234',
      items: [paneer(1)],
      idempotencyKey: key(),
    }),
  });
  test.skip(res.status === 429, 'QR ordering is rate-limited on this API');
  expect(res.ok).toBe(true);
  const placed = (await res.json()) as { order?: { id: string; trackingToken?: string }; trackingToken?: string };
  const qrId = placed.order!.id;
  const token = (placed.order?.trackingToken ?? placed.trackingToken)!;
  await seed.staff('POST', `${biz()}/orders/${qrId}/accept`);
  await status(qrId, { status: 'serving' }, seed.staff);

  const track = async () => {
    const r = await fetch(`${API_URL}/api/v1/public/order/track/${token}`, { headers: { origin: BASE_URL } });
    return ((await r.json()) as { order: Record<string, unknown> }).order;
  };
  const served = await track();
  expect(served.status).toBe('serving');
  expect(Number(served.balanceDue)).toBeGreaterThan(0);
  expect(served.canPayUpi === true || served.canPayOnline === true || Number(served.balanceDue) > 0).toBe(true);
  const bill = served.tableBill as { balanceDue: number; orders: number };
  expect(bill.orders).toBe(2);
  expect(bill.balanceDue).toBeCloseTo(
    Number((await orderOf(qrId)).balanceDue) + Number((await orderOf(staffRound.id)).balanceDue),
    2,
  );
  expect((await tableOf(t)).status).toBe('occupied');
  // The guest's tracker says the food is out and what is left to pay.
  await page.goto(`/order/track/${token}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your food is served');
  await expect(page.locator('[data-table-bill]')).toContainText('2 orders');

  // Pay the QR round: it closes, the staff round still holds the table.
  await pay(qrId);
  expect((await eventually(() => orderOf(qrId), (o) => o.status === 'completed')).status).toBe('completed');
  expect((await tableOf(t)).status).toBe('occupied');
  await status(staffRound.id, { status: 'serving' });
  await pay(staffRound.id);
  expect((await eventually(() => tableOf(t), (x) => x.status === 'available')).status).toBe('available');
});

test('P2-5: online pay-at-pickup after kitchen done says pay at the counter, stays on the till', async ({ page }) => {
  const biz2 = biz();
  await seed.host.call('PUT', `${biz2}/online-ordering/settings`, {
    enabled: true,
    acceptsTakeaway: true,
    acceptsDelivery: false,
    minOrderAmount: 0,
    acceptedPaymentMethods: ['cash'],
    estimatedPrepTime: 20,
    authEnabled: false,
  });
  const res = await fetch(`${API_URL}/api/v1/order-online/${seed.host.business.slug}/checkout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({
      items: [paneer(1)],
      orderType: 'takeaway',
      customerName: 'Online Guest',
      customerPhone: `97${String(Date.now()).slice(-8)}`,
      paymentMethod: 'cash',
      idempotencyKey: key(),
    }),
  });
  test.skip(res.status === 429, 'online checkout is rate-limited on this API');
  expect(res.ok).toBe(true);
  const placed = (await res.json()) as { order?: { id: string; trackingToken?: string }; trackingToken?: string };
  const id = placed.order!.id;
  const token = (placed.order?.trackingToken ?? placed.trackingToken)!;
  await seed.host.call('POST', `${biz2}/orders/${id}/accept`, { estimatedMinutes: 15 });
  await status(id, { status: 'serving' }, seed.staff);
  const tracked = await (
    await fetch(`${API_URL}/api/v1/public/order/track/${token}`, { headers: { origin: BASE_URL } })
  ).json();
  expect(tracked.order.status).toBe('serving');
  expect(Number(tracked.order.balanceDue)).toBeGreaterThan(0);
  await page.goto(`/order/track/${token}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ready. Collect at the counter');
  await expect(page.getByText(/^Pay ₹[\d,.]+ at the counter\.$/)).toBeVisible();
  const active = await seed.host.call<{ orders: ApiOrder[] }>('GET', `${biz2}/orders/active`);
  expect(active.orders.some((o) => o.id === id)).toBe(true);
  await pay(id);
  expect((await eventually(() => orderOf(id), (o) => o.status === 'completed')).status).toBe('completed');
});

// ── UI ──────────────────────────────────────────────────────────────────

async function ownerPage(page: Page) {
  await signIn(page, seed.host.email);
  await passConsent(page);
}

test('UI: the KDS Complete takes the ticket off the board but the bill stays open and the table held', async ({ page }) => {
  test.skip(!seed.kds, 'The kitchen display needs Pro on this API');
  const t = seed.tables.L1!;
  const order = await dineIn(t);
  await seed.host.call('PATCH', `${biz()}/orders/${order.id}/items/${order.items[0]!.id}/status`, {
    status: 'ready',
  });
  await ownerPage(page);
  await page.goto(`${seed.host.business.base}/kitchen-display/orders`);
  const ticket = page.getByRole('article', { name: orderName(order) });
  await expect(ticket).toBeVisible({ timeout: 20_000 });
  await ticket.getByRole('button', { name: 'Complete' }).click();
  // After the 3 s Undo: kitchen done, never closed while unpaid.
  await expect.poll(async () => (await orderOf(order.id)).status, { timeout: 15_000 }).toBe('serving');
  await expect(ticket).toHaveCount(0);
  expect((await tableOf(t)).status).toBe('occupied');
  // It is in the kitchen's "Recently done" list, recallable.
  await page.getByRole('button', { name: 'Recent' }).click();
  const sheet = page.getByRole('dialog', { name: 'Recently done' });
  await expect(sheet.getByRole('button', { name: `Recall order ${callOf(order)}` })).toBeVisible();
  await page.keyboard.press('Escape');
  await pay(order.id);
  await expect.poll(async () => (await tableOf(t)).status, { timeout: 15_000 }).toBe('available');
});

test('UI: the till asks whether to seat the booking or a walk-in', async ({ page }) => {
  const t = seed.tables.L2!;
  const now = istClock(0);
  const r = await seed.host.call<{ reservation?: { id: string }; id?: string }>('POST', `${biz()}/reservations`, {
    customerName: 'Kavya Rao',
    partySize: 3,
    reservationDate: now.date,
    reservationTime: now.time,
    tableId: t,
  });
  const bookingId = r.reservation?.id ?? (r.id as string);
  await seed.host.call('POST', `${biz()}/reservations/${bookingId}/confirm`).catch(() => undefined);
  await seed.host.call('PATCH', `${biz()}/tables/${t}/status`, { status: 'reserved' }).catch(() => undefined);

  await ownerPage(page);
  await page.goto(`${seed.host.business.base}/pos?table=${t}`);
  await page.getByRole('button', { name: /Paneer tikka/ }).first().click();
  await page.getByRole('button', { name: /^Send/ }).first().click();
  const dialog = page.getByRole('dialog').filter({ hasText: 'Kavya Rao' });
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await dialog.getByTestId('booking-choice-walk-in').click();
  await expect.poll(async () => (await tableOf(t)).status, { timeout: 15_000 }).toBe('occupied');
  const booking = await seed.host.call<{ reservation?: { status: string }; status?: string }>(
    'GET',
    `${biz()}/reservations/${bookingId}`,
  );
  expect((booking.reservation ?? booking).status).toBe('confirmed');
});
