// Peak-hour capacity test: how many concurrent users one API instance serves.
//
//   k6 run -e USERS=320 -e HOLD=2m test/load/capacity.js
//
// Every business gets 8 users (8 VUs), behaving like a lunch rush:
//   2 x cashier  - POS terminal: quote, order, cash payment, ~1 order / 20-40 s
//   1 x kitchen  - KDS: polls open orders every ~10 s, accepts QR orders, bumps statuses
//   1 x manager  - dashboard: stats, order list, analytics every 30-60 s
//   4 x guest    - phone at a table: QR landing, menu, quote, places an order half the time
// Staff of one business share that business's IP (one restaurant behind one NAT),
// so per-IP throttles apply exactly as they would in the field. Guests each
// get a random IP. PACE scales every think time (PACE=0.5 = twice as busy).
import { sleep } from 'k6';
import exec from 'k6/execution';
import { Trend } from 'k6/metrics';
import { businesses, call, json, lineItems, pick, between, uid, randomIp, endpointThresholds } from './lib.js';

const ROLES = ['cashier', 'kitchen', 'cashier', 'guest', 'manager', 'guest', 'guest', 'guest'];
const USERS = Number(__ENV.USERS || 80);
const BIZ = Math.min(businesses.length, Math.ceil(USERS / ROLES.length));
const PACE = Number(__ENV.PACE || 1);
const RAMP = __ENV.RAMP || '1m';
const HOLD = __ENV.HOLD || '2m';

const orderToPaid = new Trend('journey_order_to_paid_ms', true);

export const options = {
  scenarios: {
    peak: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: RAMP, target: USERS },
        { duration: HOLD, target: USERS },
        { duration: '10s', target: 0 },
      ],
      gracefulRampDown: '10s',
      gracefulStop: '10s',
    },
  },
  thresholds: {
    ...endpointThresholds([
      'GET menu (POS)', 'POST orders/quote', 'POST orders', 'POST payments (cash)', 'GET orders list',
      'GET orders/active (KDS)', 'POST orders/:id/accept', 'PATCH orders/:id/status',
      'GET business context', 'GET orders/stats', 'GET home (dashboard)', 'GET tables',
      'GET public/order (QR landing)', 'GET public/order/menu', 'POST public/order/quote',
      'POST public/order/place', 'GET public/order/track',
    ]),
    http_req_failed: ['rate<0.01'],
    'http_req_duration{kind:staff}': ['p(95)<500'],
    'http_req_duration{kind:guest}': ['p(95)<800'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const think = (lo, hi) => sleep(between(lo, hi) * PACE);

function context() {
  const vu = exec.vu.idInTest - 1;
  const b = businesses[vu % BIZ];
  const role = ROLES[Math.floor(vu / BIZ) % ROLES.length];
  return { b, role, biz: `/api/v1/business/${b.businessId}` };
}

function cashier({ b, biz }) {
  const staff = { cookie: b.cookie, ip: b.ip, tags: { kind: 'staff' } };
  if (exec.vu.iterationInScenario === 0) {
    call('GET', `${biz}/menu`, { ...staff, name: 'GET menu (POS)' });
    think(1, 5);
  }
  const items = lineItems(b);
  const dineIn = Math.random() < 0.5;
  const table = pick(b.tables);
  call('POST', `${biz}/orders/quote`, { ...staff, name: 'POST orders/quote', body: { orderType: 'takeaway', items } });
  think(2, 6);

  const started = Date.now();
  const created = call('POST', `${biz}/orders`, {
    ...staff,
    name: 'POST orders',
    body: {
      orderType: dineIn ? 'dine_in' : 'takeaway',
      ...(dineIn ? { tableId: table.id, tableNumber: table.number } : {}),
      items,
      idempotencyKey: `k6-${uid()}`,
    },
  });
  const order = json(created)?.order;
  if (order) {
    think(1, 3);
    const due = Number(order.balanceDue ?? order.pricing?.total);
    const pay = (retry) =>
      call('POST', `${biz}/payments`, {
        ...staff,
        name: 'POST payments (cash)',
        ok: retry ? [200, 201] : [200, 201, 429],
        body: { orderId: order.id, amount: due, method: 'cash', idempotencyKey: `k6-${uid()}`, cashReceived: Math.ceil(due / 100) * 100 },
      });
    let paid = pay(false);
    if (__ENV.DEBUG && paid.status >= 300) console.warn(paid.status, JSON.stringify(due), paid.body.slice(0, 300));
    // The payments route allows 1 per 2 s per IP; a second till in the same
    // restaurant can collide. The POS retries after Retry-After, so do we.
    if (paid.status === 429) {
      sleep(Number(paid.headers['Retry-After'] || 2) + Math.random());
      paid = pay(true);
    }
    if (paid.status < 300) orderToPaid.add(Date.now() - started);
  }
  if (Math.random() < 0.2) call('GET', `${biz}/orders?limit=20`, { ...staff, name: 'GET orders list' });
  think(20, 40);
}

const NEXT = { pending_approval: null, active: 'preparing', confirmed: 'preparing', preparing: 'ready', ready: 'completed' };

function kitchen({ b, biz }) {
  const staff = { cookie: b.cookie, ip: b.ip, tags: { kind: 'staff' } };
  const res = call('GET', `${biz}/orders/active`, { ...staff, name: 'GET orders/active (KDS)' });
  const orders = json(res)?.orders ?? json(res)?.data ?? (Array.isArray(json(res)) ? json(res) : []);
  let bumps = 0;
  for (const o of orders) {
    if (bumps >= 3) break;
    if (o.status === 'pending_approval') {
      call('POST', `${biz}/orders/${o.id}/accept`, { ...staff, name: 'POST orders/:id/accept', ok: [200, 201, 409] });
      bumps++;
    } else if (NEXT[o.status] && Math.random() < 0.5) {
      call('PATCH', `${biz}/orders/${o.id}/status`, {
        ...staff,
        name: 'PATCH orders/:id/status',
        body: { status: NEXT[o.status] },
        ok: [200, 400, 409],
      });
      bumps++;
    }
  }
  think(8, 12);
}

function manager({ b, biz }) {
  const staff = { cookie: b.cookie, ip: b.ip, tags: { kind: 'staff' } };
  call('GET', `/api/v1/business/slug/${b.slug}/context`, { ...staff, name: 'GET business context' });
  call('GET', `${biz}/orders/stats?period=today`, { ...staff, name: 'GET orders/stats' });
  call('GET', `${biz}/home`, { ...staff, name: 'GET home (dashboard)' });
  call('GET', `${biz}/orders?limit=20`, { ...staff, name: 'GET orders list' });
  call('GET', `${biz}/tables`, { ...staff, name: 'GET tables' });
  think(30, 60);
}

function guest({ b }) {
  const g = { ip: randomIp(), headers: { 'x-device-id': `k6dev${uid()}` }, tags: { kind: 'guest' } };
  const table = pick(b.tables);
  const pub = `/api/v1/public/order/${b.slug}`;
  call('GET', `${pub}?table=${encodeURIComponent(table.number)}`, { ...g, name: 'GET public/order (QR landing)' });
  call('GET', `${pub}/menu`, { ...g, name: 'GET public/order/menu' });
  think(20, 60);
  const items = lineItems(b, 3).map((l) => ({ ...l, quantity: 1 }));
  call('POST', `${pub}/quote`, { ...g, name: 'POST public/order/quote', body: { items } });
  think(5, 15);
  if (Math.random() < 0.5) {
    const phone = `+9198${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    const placed = call('POST', `${pub}/place`, {
      ...g,
      name: 'POST public/order/place',
      // 409 = this table already has 2 unaccepted QR orders (anti-abuse cap, expected under load)
      ok: [200, 201, 409],
      body: { tableNumber: table.number, customerName: 'Load Guest', customerPhone: phone, items, idempotencyKey: `k6-${uid()}` },
    });
    const token = json(placed)?.trackingToken;
    if (token) {
      think(10, 20);
      call('GET', `/api/v1/public/order/track/${token}`, { ...g, name: 'GET public/order/track' });
    }
  }
  think(30, 90);
}

const handlers = { cashier, kitchen, manager, guest };

export default function () {
  const ctx = context();
  handlers[ctx.role](ctx);
}

export { handleSummary } from './summary.js';
