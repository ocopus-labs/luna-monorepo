// Throughput ceiling: a fixed request rate (open model, no think time) of the
// production mix, to find the RPS at which one API instance saturates.
//
//   k6 run -e RATE=400 -e DURATION=60s test/load/throughput.js
//
// Each request gets a random source IP so per-IP throttles stay out of the
// measurement; payments are left out because their 1-per-2s-per-IP limit
// would dominate the result.
import exec from 'k6/execution';
import { businesses, call, lineItems, uid, randomIp, endpointThresholds } from './lib.js';

const RATE = Number(__ENV.RATE || 200);
const DURATION = __ENV.DURATION || '60s';

// weight, name, request
const MIX = [
  [30, 'GET orders/active (KDS)', (b, biz, s) => call('GET', `${biz}/orders/active`, { ...s, name: 'GET orders/active (KDS)' })],
  [15, 'GET menu (POS)', (b, biz, s) => call('GET', `${biz}/menu`, { ...s, name: 'GET menu (POS)' })],
  [15, 'POST orders', (b, biz, s) =>
    call('POST', `${biz}/orders`, { ...s, name: 'POST orders', body: { orderType: 'takeaway', items: lineItems(b), idempotencyKey: `k6-${uid()}` } })],
  [10, 'POST orders/quote', (b, biz, s) => call('POST', `${biz}/orders/quote`, { ...s, name: 'POST orders/quote', body: { orderType: 'takeaway', items: lineItems(b) } })],
  [10, 'GET orders list', (b, biz, s) => call('GET', `${biz}/orders?limit=20`, { ...s, name: 'GET orders list' })],
  [5, 'GET home (dashboard)', (b, biz, s) => call('GET', `${biz}/home`, { ...s, name: 'GET home (dashboard)' })],
  [5, 'GET orders/stats', (b, biz, s) => call('GET', `${biz}/orders/stats?period=today`, { ...s, name: 'GET orders/stats' })],
  [10, 'GET public/order/menu', (b) =>
    call('GET', `/api/v1/public/order/${b.slug}/menu`, { ip: randomIp(), name: 'GET public/order/menu' })],
];
const TOTAL = MIX.reduce((a, [w]) => a + w, 0);

export const options = {
  scenarios: {
    mix: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.min(2000, RATE),
      maxVUs: Math.max(200, RATE * 5),
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
    dropped_iterations: ['count<1'],
    ...endpointThresholds(MIX.map(([, n]) => n)),
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export default function () {
  const b = businesses[exec.scenario.iterationInTest % businesses.length];
  const biz = `/api/v1/business/${b.businessId}`;
  let r = Math.random() * TOTAL;
  for (const [w, , fn] of MIX) {
    // Random source IP per request: this test measures the server, not the per-IP throttle.
    if ((r -= w) < 0) return fn(b, biz, { cookie: b.cookie, ip: randomIp() });
  }
}

export { handleSummary } from './summary.js';
