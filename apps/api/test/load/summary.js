// Writes a compact per-endpoint JSON next to the default text summary.
//   k6 run -e OUT=results/capacity-320.json ...
import { textSummary } from 'https://jslib.k6.io/k6-summary/0.1.0/index.js';

export function handleSummary(data) {
  const endpoints = {};
  for (const [key, m] of Object.entries(data.metrics)) {
    const match = key.match(/^http_req_duration\{name:(.+)\}$/);
    if (match && m.values) endpoints[match[1]] = m.values;
  }
  const v = (name, field) => data.metrics[name]?.values?.[field];
  const compact = {
    users: Number(__ENV.USERS || 0) || undefined,
    rate: Number(__ENV.RATE || 0) || undefined,
    requests: v('http_reqs', 'count'),
    rps: v('http_reqs', 'rate'),
    failedRate: v('http_req_failed', 'rate'),
    throttled429: v('throttled_429', 'count') || 0,
    unexpected: v('unexpected_status', 'count') || 0,
    p50: v('http_req_duration', 'med'),
    p95: v('http_req_duration', 'p(95)'),
    p99: v('http_req_duration', 'p(99)'),
    staffP95: data.metrics['http_req_duration{kind:staff}']?.values?.['p(95)'],
    guestP95: data.metrics['http_req_duration{kind:guest}']?.values?.['p(95)'],
    orderToPaidP95: v('journey_order_to_paid_ms', 'p(95)'),
    thresholdsPassed: Object.values(data.metrics).every((m) => !m.thresholds || Object.values(m.thresholds).every((t) => t.ok)),
    endpoints,
  };
  const out = { stdout: textSummary(data, { indent: ' ', enableColors: false }) };
  if (__ENV.OUT) out[__ENV.OUT] = JSON.stringify(compact, null, 2);
  return out;
}
