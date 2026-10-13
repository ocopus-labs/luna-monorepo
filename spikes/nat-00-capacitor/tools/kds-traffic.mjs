#!/usr/bin/env node
/**
 * Kitchen traffic for the KDS soak on a LOCAL test stack (never the hosted
 * preview): a new takeaway order every --every seconds; orders older than
 * --keep seconds are bumped (items ready, order completed) so the board holds
 * a realistic, bounded load for hours.
 *
 *   node tools/kds-traffic.mjs --api http://localhost:3010 --origin http://localhost:5181 \
 *     --seed results/local-seed.json [--every 45] [--keep 300] [--minutes 720]
 *
 * The seed file comes from tools/seed-local.mjs (email, password, base).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const API = arg('api', 'http://localhost:3010');
const ORIGIN = arg('origin', 'http://localhost:5181');
if (/rohitk06\.in/.test(API + ORIGIN)) {
  console.error('refusing to create orders on the hosted preview');
  process.exit(2);
}
const seed = JSON.parse(readFileSync(arg('seed', 'results/local-seed.json'), 'utf8'));
const every = Number(arg('every', 45)) * 1000;
const keep = Number(arg('keep', 300)) * 1000;
const until = Date.now() + Number(arg('minutes', 720)) * 60_000;

const signIn = await fetch(`${API}/api/auth/sign-in/email`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: ORIGIN },
  body: JSON.stringify({ email: seed.email, password: seed.password }),
});
if (!signIn.ok) throw new Error(`sign-in ${signIn.status}`);
const cookie = signIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
async function call(method, path, body) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(`${API}${path}`, {
      method,
      headers: { origin: ORIGIN, cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (r.status === 429 && attempt < 8) {
      await new Promise((res) => setTimeout(res, 1500));
      continue;
    }
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json().catch(() => null);
  }
}

const slug = seed.base.split('/').pop();
const ctx = await call('GET', `/api/v1/business/slug/${slug}/context`);
const businessId = ctx.business?.id ?? ctx.id;
const menu = await call('GET', `/api/v1/business/${businessId}/menu/items?limit=200`);
const items = (menu.items ?? menu.data ?? menu).filter((i) => i.isAvailable !== false && !i.modifiers?.sizes?.length);
const base = `/api/v1/business/${businessId}`;
const open = [];
let made = 0;
console.log(`kds traffic: business ${businessId}, ${items.length} items, every ${every / 1000}s, keep ${keep / 1000}s`);

async function tick() {
  const lines = Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () => {
    const it = items[Math.floor(Math.random() * items.length)];
    return { menuItemId: it.id, name: it.name, quantity: 1 + Math.floor(Math.random() * 2), basePrice: Number(it.price) };
  });
  const r = await call('POST', `${base}/orders`, { orderType: 'takeaway', items: lines, idempotencyKey: `nat00-${randomUUID()}` });
  const order = r.order;
  try {
    await call('POST', `${base}/orders/${order.id}/accept`);
  } catch {
    // staff-created orders are usually already accepted
  }
  open.push({ order, at: Date.now() });
  made++;
  while (open.length && Date.now() - open[0].at > keep) {
    const { order: old } = open.shift();
    await call('PATCH', `${base}/orders/${old.id}/items/bulk-status`, { itemIds: old.items.map((i) => i.id), status: 'ready' }).catch(() => {});
    await call('PATCH', `${base}/orders/${old.id}/status`, { status: 'completed' }).catch(() => {});
  }
  console.log(`${new Date().toISOString().slice(11, 19)} order #${made} ${order.orderNumber ?? order.id} (${lines.length} lines), ${open.length} open`);
}

while (Date.now() < until) {
  await tick().catch((e) => console.error('tick failed:', e.message));
  await new Promise((r) => setTimeout(r, every));
}
