// Realtime capacity: N kitchen/POS screens hold a Socket.IO connection on
// /orders while orders are placed, and we measure how long a new ticket takes
// to reach every screen of its business.
//
//   k6 run -e SOCKETS=1000 -e ORDER_RATE=10 -e HOLD=2m test/load/sockets.js
//
// Speaks the Engine.IO v4 / Socket.IO v5 wire protocol by hand over k6/ws.
import ws from 'k6/ws';
import { check } from 'k6';
import exec from 'k6/execution';
import { Counter, Trend, Rate } from 'k6/metrics';
import { BASE, ORIGIN, businesses, call, lineItems, uid, endpointThresholds } from './lib.js';

const SOCKETS = Number(__ENV.SOCKETS || 200);
const ORDER_RATE = Number(__ENV.ORDER_RATE || 5);
const HOLD = __ENV.HOLD || '2m';
const RAMP = __ENV.RAMP || '30s';
// Up to 4 screens per business (KDS, two tills, manager), like a real site.
const BIZ = Math.min(businesses.length, Math.ceil(SOCKETS / 4));

const toMs = (d) => (d.endsWith('m') ? parseFloat(d) * 60000 : parseFloat(d) * 1000);

const connectMs = new Trend('ws_connect_to_joined_ms', true);
const lagMs = new Trend('ws_order_created_lag_ms', true);
const events = new Counter('ws_order_events');
const joined = new Rate('ws_join_ok');

export const options = {
  scenarios: {
    screens: {
      executor: 'ramping-vus',
      exec: 'screen',
      startVUs: 0,
      stages: [
        { duration: RAMP, target: SOCKETS },
        { duration: HOLD, target: SOCKETS },
      ],
      gracefulRampDown: '5s',
    },
    orders: {
      executor: 'constant-arrival-rate',
      exec: 'placeOrder',
      rate: ORDER_RATE,
      timeUnit: '1s',
      startTime: RAMP,
      duration: HOLD,
      preAllocatedVUs: Math.max(10, ORDER_RATE * 2),
      maxVUs: Math.max(50, ORDER_RATE * 10),
    },
  },
  thresholds: {
    ws_join_ok: ['rate>0.99'],
    ws_order_created_lag_ms: ['p(95)<1000'],
    ...endpointThresholds(['POST orders']),
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export function screen() {
  const vu = exec.vu.idInTest - 1;
  const b = businesses[vu % BIZ];
  const url = `${BASE.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`;
  const opened = Date.now();
  const remaining = toMs(RAMP) + toMs(HOLD) - (Date.now() - exec.scenario.startTime);

  const res = ws.connect(url, { headers: { cookie: b.cookie, origin: ORIGIN, 'x-forwarded-for': b.ip } }, (socket) => {
    socket.on('message', (msg) => {
      if (__ENV.DEBUG) console.log('<<', msg.slice(0, 160));
      if (msg === '2') return socket.send('3'); // engine.io ping -> pong
      if (msg.startsWith('0')) return socket.send('40/orders,'); // open -> connect namespace
      if (msg.startsWith('40/orders,')) return socket.send(`42/orders,1${JSON.stringify(['join:business', b.businessId])}`);
      // join:business answers with a `joined` event (or an error ack carrying a code)
      if (msg.startsWith('43/orders,1')) {
        const ack = JSON.parse(msg.slice('43/orders,1'.length))[0];
        if (ack && ack.code) joined.add(false);
        return;
      }
      if (msg.startsWith('42/orders,')) {
        const [event, payload] = JSON.parse(msg.slice('42/orders,'.length));
        if (event === 'exception') joined.add(false);
        if (event === 'joined') {
          joined.add(true);
          connectMs.add(Date.now() - opened);
        }
        if (event === 'order:created' && payload?.createdAt) {
          events.add(1);
          lagMs.add(Date.now() - Date.parse(payload.createdAt));
        }
      }
    });
    socket.setTimeout(() => socket.close(), Math.max(5000, remaining));
  });
  check(res, { 'ws upgraded (101)': (r) => r && r.status === 101 });
}

export function placeOrder() {
  const b = businesses[Math.floor(Math.random() * BIZ)];
  call('POST', `/api/v1/business/${b.businessId}/orders`, {
    cookie: b.cookie,
    ip: b.ip,
    name: 'POST orders',
    body: { orderType: 'takeaway', items: lineItems(b), idempotencyKey: `k6-${uid()}` },
  });
}

export { handleSummary } from './summary.js';
