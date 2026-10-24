// CAT-4 catalog read benchmark: a fixed request rate of the two catalog-read
// hot paths, `GET …/menu` (the POS menu) and `POST …/orders` (priced from
// the catalog), half each, against menus seeded with `seed.mjs --items 300`.
// It was run twice on the same build and fixtures, once with the API started
// with CATALOG_READS=json (the pre-CAT-4 compat-copy reads) and once without
// (rows), comparing p95 per endpoint (docs/benchmarks/2026-10-24-catalog-rows.md).
// CAT-7a retired that switch: a run now measures the rows path only.
//
//   k6 run -e RATE=100 -e DURATION=60s test/load/catalog.js
import exec from 'k6/execution';
import { businesses, call, lineItems, uid, randomIp, endpointThresholds } from './lib.js';

const RATE = Number(__ENV.RATE || 100);
const DURATION = __ENV.DURATION || '60s';
const NAMES = ['GET menu (POS)', 'POST orders'];

export const options = {
  scenarios: {
    catalog: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.min(1000, RATE),
      maxVUs: Math.max(200, RATE * 5),
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    dropped_iterations: ['count<1'],
    ...endpointThresholds(NAMES),
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export default function () {
  const n = exec.scenario.iterationInTest;
  const b = businesses[n % businesses.length];
  const biz = `/api/v1/business/${b.businessId}`;
  const s = { cookie: b.cookie, ip: randomIp() };
  if (n % 2 === 0) {
    call('GET', `${biz}/menu`, { ...s, name: NAMES[0] });
  } else {
    call('POST', `${biz}/orders`, {
      ...s,
      name: NAMES[1],
      body: { orderType: 'takeaway', items: lineItems(b), idempotencyKey: `k6-${uid()}` },
    });
  }
}

export { handleSummary } from './summary.js';
