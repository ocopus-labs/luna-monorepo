// RX-41 pilot-readiness load test: a clothing chain's busy day on the Trendz
// retail demo topped up to 20k variants per outlet. Opt-in only: never part
// of CI. Results: docs/benchmarks/2026-10-27-retail-pilot-load.md.
//
//   RETAIL_DEMO_NS=rx41 pnpm --filter api seed:retail-demo --reset --variants=20000   # pos_test, own copy
//   node --env-file=<bench env> test/load/retail-prep.mjs --ns rx41    # retail-fixtures.json
//   k6 run -e DURATION=3m test/load/retail.js                       # realistic peak
//   k6 run -e PACE=0 -e DURATION=90s test/load/retail.js            # no think time: the ceiling
//
// Scenarios, all at once:
//   tills (16 VUs: 8 stores x 2 tills) - a sale: scan 1-4 tags (`catalog/lookup`
//     by barcode), price it (`orders/quote`), ring it up and settle it in one
//     call (`POST orders` with `settle`). Mix: 15 % a line discount and 10 %
//     the FESTIVE10 order discount (rung up by the manager, as at the store),
//     ~30 % salesperson, 8 % on account for a credit customer, the rest UPI /
//     cash / card / split. The Kids 10 % scheme (retail-prep) applies itself.
//     Every ~20 bills the till asks `menu/changes` (the delta catalog).
//   hq (1 VU, owner) - Brand HQ today, compare, sales, stock by SKU.
//   backoffice (1 VU, owner) - a direct GRN at the DC (6 lines), then a DC ->
//     store transfer of what that GRN received, created and dispatched, alternately.
//   priceEdit (1 VU, owner) - from a third of the way in, a variant price
//     edit at one store every ~15 s (tills then fold the delta).
// Each store's staff share one client IP (one shop behind one NAT).
// Knobs: PACE (think-time scale, 1 = realistic busy store, 0 = none),
// DURATION, FIXTURES, BASE, OUT (compact JSON summary).
import http from 'k6/http';
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { SharedArray } from 'k6/data';
import { Counter, Trend } from 'k6/metrics';

const FIXTURES = __ENV.FIXTURES || './retail-fixtures.json';
const fx = new SharedArray('retail', () => [JSON.parse(open(FIXTURES))])[0];
const BASE = __ENV.BASE || fx.base;
const PACE = Number(__ENV.PACE ?? 1);
const DURATION = __ENV.DURATION || '3m';
const TILLS = fx.stores.length * 2;

const unexpected = new Counter('unexpected_status');
const throttled = new Counter('throttled_429');
const bills = new Counter('bills');
const overrides = new Counter('stock_overrides');
const billMs = new Trend('journey_bill_ms', true);

const NAMES = [
  'GET catalog/lookup (scan)',
  'POST orders/quote',
  'POST orders (settle)',
  'GET menu/changes',
  'GET hq/today',
  'GET hq/compare',
  'GET hq/sales',
  'GET hq/stock',
  'POST goods-receipts (direct GRN)',
  'POST transfers',
  'POST transfers/:id/approve',
  'POST transfers/:id/dispatch',
  'PATCH variant price',
];

export const options = {
  scenarios: {
    tills: { executor: 'constant-vus', vus: TILLS, duration: DURATION, exec: 'till' },
    hq: { executor: 'constant-vus', vus: 1, duration: DURATION, exec: 'hq' },
    backoffice: { executor: 'constant-vus', vus: 1, duration: DURATION, exec: 'backoffice' },
    priceEdit: { executor: 'constant-vus', vus: 1, duration: DURATION, exec: 'priceEdit' },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    ...Object.fromEntries(NAMES.map((n) => [`http_req_duration{name:${n}}`, ['max>=0']])),
    ...Object.fromEntries(NAMES.map((n) => [`http_reqs{name:${n}}`, ['count>=0']])),
    ...Object.fromEntries(NAMES.map((n) => [`http_req_failed{name:${n}}`, ['rate>=0']])),
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const chance = (p) => Math.random() < p;
const think = (lo, hi) => {
  if (PACE > 0) sleep((lo + Math.random() * (hi - lo)) * PACE);
};
const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const round2 = (n) => Math.round(n * 100) / 100;

function call(method, path, { body, cookie, ip, name, ok = [200, 201] } = {}) {
  const res = http.request(method, BASE + path, body === undefined ? null : JSON.stringify(body), {
    headers: {
      'content-type': 'application/json',
      origin: fx.origin,
      // CAT-9: a till that reads variants (else variant lookups 404).
      'x-ocopus-app-version': '2',
      ...(ip ? { 'x-forwarded-for': ip } : {}),
      ...(cookie ? { cookie } : {}),
    },
    tags: { name },
    responseCallback: http.expectedStatuses(...ok),
  });
  if (res.status === 429) {
    throttled.add(1, { name });
    if (__ENV.DEBUG) console.warn(`${name} 429 ${String(res.body).slice(0, 200)} by=${cookie === undefined ? '-' : cookie.slice(-6)}`);
  }
  else if (!ok.includes(res.status)) {
    unexpected.add(1, { name, status: String(res.status) });
    if (__ENV.DEBUG) console.warn(`${name} ${res.status} ${String(res.body).slice(0, 300)}`);
  }
  check(res, { [`${name} ok`]: (r) => ok.includes(r.status) });
  return res;
}
const body = (res) => {
  try {
    return res.json();
  } catch {
    return null;
  }
};

/** Tenders for a total: UPI, cash (with change), card, or a cash + UPI split. */
function tenders(total) {
  const r = Math.random();
  if (r < 0.4) return [{ method: 'upi', amount: total, transactionReference: `K6${uid()}` }];
  if (r < 0.65) {
    const handed = Math.ceil(total / 100) * 100;
    return [{ method: 'cash', amount: total, cashReceived: handed }];
  }
  if (r < 0.9) return [{ method: 'card', amount: total, transactionReference: `K6${uid()}` }];
  const cash = round2(Math.min(total, Math.floor(total / 2 / 10) * 10));
  return cash > 0 && cash < total
    ? [
        { method: 'cash', amount: cash },
        { method: 'upi', amount: round2(total - cash), transactionReference: `K6${uid()}` },
      ]
    : [{ method: 'upi', amount: total, transactionReference: `K6${uid()}` }];
}

const split = {};
function stocked(store) {
  split[store.key] ??= {
    real: store.variants.filter((v) => !v.filler),
    filler: store.variants.filter((v) => v.filler),
  };
  return split[store.key].real.length ? split[store.key].real : store.variants;
}
function filler(store) {
  stocked(store);
  return split[store.key].filler.length ? split[store.key].filler : store.variants;
}

let lastRevision = 0;
let billNo = 0;

export function till() {
  const vu = exec.vu.idInTest - 1;
  const store = fx.stores[Math.floor(vu / 2) % fx.stores.length];
  const t = store.tills[vu % 2];
  const biz = `/api/v1/business/${store.businessId}`;
  const s = { cookie: t.cookie, ip: store.ip };
  const started = Date.now();

  // Scan the tags.
  const n = chance(0.5) ? 1 : chance(0.6) ? 2 : chance(0.6) ? 3 : 4;
  const lines = [];
  for (let i = 0; i < n; i++) {
    // 85 % of tags are stocked styles; 15 % the never-stocked filler (the
    // till then asks "Sell it anyway?" and the cashier confirms).
    const v = pick(chance(0.85) ? stocked(store) : filler(store));
    const res = call('GET', `${biz}/catalog/lookup?code=${encodeURIComponent(v.barcode)}`, {
      ...s,
      name: 'GET catalog/lookup (scan)',
    });
    const hit = body(res);
    const price = hit?.item?.variants?.find((x) => x.id === v.id)?.price ?? hit?.item?.price ?? v.price;
    lines.push({ menuItemId: v.itemId, variantId: v.id, name: v.name, quantity: 1, basePrice: price });
    think(1, 3);
  }
  const lineDiscount = chance(0.15);
  if (lineDiscount) lines[0].discount = { type: 'percentage', value: pick([10, 15, 20]) };
  const scheme = !lineDiscount && chance(0.1);
  const onAccount = store.customers.length > 0 && chance(0.08);
  const byManager = lineDiscount || scheme;
  const who = byManager ? { cookie: store.manager, ip: store.ip } : s;
  const dto = {
    orderType: 'counter',
    items: lines,
    ...(chance(0.3) ? { salesStaffId: pick(store.salesStaff) } : {}),
    ...(onAccount ? { customerId: pick(store.customers) } : {}),
    ...(scheme
      ? { discount: { type: 'percentage', value: 10, code: 'FESTIVE10', reason: 'Festive sale scheme' } }
      : {}),
  };
  const q = body(call('POST', `${biz}/orders/quote`, { ...who, body: dto, name: 'POST orders/quote' }));
  const total = round2(q?.pricing?.total ?? lines.reduce((a, l) => a + l.basePrice, 0));
  think(2, 5); // customer pays
  const payments = onAccount ? [{ method: 'on_account', amount: total }] : tenders(total);
  const sell = () =>
    call('POST', `${biz}/orders`, {
      ...who,
      name: 'POST orders (settle)',
      ok: [200, 201, 409],
      body: { ...dto, idempotencyKey: `k6-rx41-${uid()}`, settle: { payments } },
    });
  let res = sell();
  // "Sell it anyway?": the cashier confirms each out-of-stock line.
  for (let tries = 0; res.status === 409 && tries < 4; tries++) {
    const err = body(res);
    const idx = err?.details?.lineIndex;
    if (err?.code !== 'ITEM_OUT_OF_STOCK' || !err?.details?.overridable || dto.items[idx] === undefined) break;
    dto.items[idx].stockOverride = true;
    overrides.add(1);
    think(1, 2); // the cashier reads "Sell it anyway?" and confirms
    res = sell();
  }
  if (res.status === 409) unexpected.add(1, { name: 'POST orders (settle)', status: '409' });
  if (res.status === 201 || res.status === 200) {
    bills.add(1);
    billMs.add(Date.now() - started);
  }

  // The delta catalog, as a till polls it.
  billNo += 1;
  if (billNo % 20 === 1) {
    const c = body(call('GET', `${biz}/menu/changes?since=${lastRevision}`, { ...s, name: 'GET menu/changes' }));
    const rev = c?.revision ?? c?.toRevision ?? c?.head?.revision;
    if (typeof rev === 'number') lastRevision = rev;
  }
  think(3, 8); // next customer
}

export function hq() {
  if (!fx.franchiseId) return sleep(5);
  const f = `/api/v1/franchise/${fx.franchiseId}/hq`;
  const s = { cookie: fx.owner.cookie, ip: fx.owner.ip };
  call('GET', `${f}/today`, { ...s, name: 'GET hq/today' });
  think(3, 6);
  call('GET', `${f}/compare`, { ...s, name: 'GET hq/compare' });
  think(3, 6);
  call('GET', `${f}/sales`, { ...s, name: 'GET hq/sales' });
  think(3, 6);
  call('GET', `${f}/stock?by=sku&limit=50${chance(0.5) ? '&q=LD00' : ''}`, { ...s, name: 'GET hq/stock' });
  think(5, 10);
}

/** `n` different picks (a document refuses the same variant twice). */
function distinct(arr, n) {
  const seen = new Set();
  const out = [];
  for (let i = 0; out.length < n && i < n * 10; i++) {
    const x = pick(arr);
    if (!seen.has(x.variantId)) {
      seen.add(x.variantId);
      out.push(x);
    }
  }
  return out;
}

let boTurn = 0;
/** What the last GRN brought into the DC: the next transfer sends some of it on. */
let received = [];
export function backoffice() {
  const s = { cookie: fx.owner.cookie, ip: fx.owner.ip };
  const dc = fx.dc;
  boTurn += 1;
  if (boTurn % 2 === 1 && dc.supplierId) {
    const lines = distinct(dc.lines, 6).map((l) => {
      return {
        catalogItemId: l.catalogItemId,
        variantId: l.variantId,
        quantity: 10 + Math.floor(Math.random() * 20),
        unitCost: round2(l.price * 0.42),
      };
    });
    const grn = call('POST', `/api/v1/business/${dc.businessId}/goods-receipts`, {
      ...s,
      name: 'POST goods-receipts (direct GRN)',
      body: { supplierId: dc.supplierId, lines, supplierInvoiceNo: `K6-${uid()}`.slice(0, 16), freightAmount: 250 },
    });
    if (grn.status === 201 || grn.status === 200) received = lines;
  } else if (received.length) {
    const to = pick(fx.stores.filter((x) => x.key !== 'ahmedabad'));
    const lines = received.slice(0, 5).map((l) => ({ catalogItemId: l.catalogItemId, variantId: l.variantId, qty: 2 }));
    received = [];
    const tr = body(
      call('POST', `/api/v1/business/${dc.businessId}/inventory/transfers`, {
        ...s,
        name: 'POST transfers',
        body: { fromBusinessId: dc.businessId, toBusinessId: to.businessId, lines, idempotencyKey: `k6-${uid()}` },
      }),
    );
    const id = tr?.transfer?.id ?? tr?.id;
    if (id) {
      const status = tr?.transfer?.status ?? tr?.status;
      if (status === 'requested') {
        call('POST', `/api/v1/business/${dc.businessId}/inventory/transfers/${id}/approve`, {
          ...s,
          name: 'POST transfers/:id/approve',
          body: { idempotencyKey: `k6-${uid()}` },
        });
      }
      call('POST', `/api/v1/business/${dc.businessId}/inventory/transfers/${id}/dispatch`, {
        ...s,
        name: 'POST transfers/:id/dispatch',
        body: { idempotencyKey: `k6-${uid()}` },
      });
    }
  }
  think(8, 12);
}

export function priceEdit() {
  const elapsed = exec.instance.currentTestRunDuration;
  const total = Number(String(DURATION).replace(/[^0-9]/g, '')) * (String(DURATION).endsWith('m') ? 60000 : 1000);
  if (elapsed < total / 3) return sleep(2);
  const store = pick(fx.stores);
  const v = pick(store.variants);
  // Down only: a tag price may not go above the MRP.
  const price = round2(v.price - (chance(0.5) ? 50 : 100));
  call('PATCH', `/api/v1/business/${store.businessId}/menu/items/${v.itemId}/variants/${v.id}`, {
    cookie: fx.owner.cookie,
    ip: fx.owner.ip,
    name: 'PATCH variant price',
    body: { price: price > 100 ? price : v.price },
  });
  sleep(PACE > 0 ? 15 : 5);
}

export function handleSummary(data) {
  const endpoints = {};
  for (const [key, m] of Object.entries(data.metrics)) {
    const match = key.match(/^http_req_duration\{name:(.+)\}$/);
    if (match && m.values)
      endpoints[match[1]] = {
        ...m.values,
        count: data.metrics[`http_reqs{name:${match[1]}}`]?.values?.count ?? 0,
        failed: data.metrics[`http_req_failed{name:${match[1]}}`]?.values?.rate ?? 0,
      };
  }
  const v = (name, field) => data.metrics[name]?.values?.[field];
  const compact = {
    pace: PACE,
    duration: DURATION,
    requests: v('http_reqs', 'count'),
    rps: v('http_reqs', 'rate'),
    failedRate: v('http_req_failed', 'rate'),
    throttled429: v('throttled_429', 'count') || 0,
    unexpected: v('unexpected_status', 'count') || 0,
    bills: v('bills', 'count') || 0,
    stockOverrides: v('stock_overrides', 'count') || 0,
    billP95: v('journey_bill_ms', 'p(95)'),
    endpoints,
  };
  const lines = Object.entries(endpoints)
    .sort()
    .map(
      ([n, x]) =>
        `${n.padEnd(36)} n ${String(x.count).padStart(6)}  fail ${(x.failed * 100).toFixed(1).padStart(5)} %  p50 ${x.med.toFixed(1).padStart(7)}  p95 ${x['p(95)'].toFixed(1).padStart(7)}  p99 ${(x['p(99)'] ?? 0).toFixed(1).padStart(7)}  max ${x.max.toFixed(0).padStart(6)} ms`,
    );
  const text = [
    `requests ${compact.requests} (${(compact.rps ?? 0).toFixed(1)}/s), failed ${((compact.failedRate ?? 0) * 100).toFixed(2)} %, 429 ${compact.throttled429}, bills ${compact.bills}`,
    ...lines,
    '',
  ].join('\n');
  const out = { stdout: text };
  if (__ENV.OUT) out[__ENV.OUT] = JSON.stringify(compact, null, 2);
  return out;
}
