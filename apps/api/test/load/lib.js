// Shared helpers for the k6 scripts. Fixtures come from seed.mjs.
import http from 'k6/http';
import { check } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter } from 'k6/metrics';

// Parsed once and shared read-only across VUs; parsing per VU runs k6 out of
// memory in the thousands of VUs.
const fixtureFile = __ENV.FIXTURES || './fixtures.json';
const meta = new SharedArray('meta', () => {
  const { base, origin } = JSON.parse(open(fixtureFile));
  return [{ base, origin }];
})[0];
// BASES=http://a,http://b spreads VUs round-robin over several API instances
// (what a load balancer would do); each VU sticks to one.
const BASES = (__ENV.BASES || __ENV.BASE || meta.base).split(',');
export const BASE = BASES[(__VU || 0) % BASES.length];
export const ORIGIN = meta.origin;
export const businesses = new SharedArray('businesses', () => JSON.parse(open(fixtureFile)).businesses);

export const throttled = new Counter('throttled_429');
export const unexpected = new Counter('unexpected_status');

export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const between = (lo, hi) => lo + Math.random() * (hi - lo);
export const uid = () =>
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
export const randomIp = () =>
  `100.${64 + Math.floor(Math.random() * 64)}.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;

/**
 * One HTTP call. `name` groups URLs with ids in them for per-endpoint stats.
 * `ok` lists the statuses that count as success for this call.
 */
export function call(method, path, { body, cookie, ip, name, ok = [200, 201], headers = {}, tags = {} } = {}) {
  const res = http.request(method, BASE + path, body === undefined ? null : JSON.stringify(body), {
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      ...(ip ? { 'x-forwarded-for': ip } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    tags: { ...tags, name: name || path },
    responseCallback: http.expectedStatuses(...ok),
  });
  if (res.status === 429) throttled.add(1, { name: name || path });
  else if (!ok.includes(res.status)) unexpected.add(1, { name: name || path, status: String(res.status) });
  check(res, { [`${name || path} ok`]: (r) => ok.includes(r.status) });
  return res;
}

export const json = (res) => {
  try {
    return res.json();
  } catch {
    return null;
  }
};

export function lineItems(b, max = 4) {
  const n = 1 + Math.floor(Math.random() * max);
  const lines = [];
  for (let i = 0; i < n; i++) {
    const it = pick(b.items);
    lines.push({ menuItemId: it.id, name: it.name, quantity: 1 + Math.floor(Math.random() * 2), basePrice: it.price });
  }
  return lines;
}

/** Per-endpoint latency only shows up in the summary when a threshold names it. */
export const endpointThresholds = (names) =>
  Object.fromEntries(names.map((n) => [`http_req_duration{name:${n}}`, ['max>=0']]));
