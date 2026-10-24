// Seeds N synthetic businesses for the k6 load tests and writes fixtures.json.
//
//   node --env-file=.env.bench test/load/seed.mjs --businesses 100
//
// Each business gets its own owner account, its own client IP (sent as
// X-Forwarded-For, which the API trusts under TRUST_PROXY=1, so the per-IP
// throttler buckets behave like separate restaurants behind separate NATs),
// a 3-category / 12-item menu (`--items N` pads it), 20 tables and QR
// ordering switched on.
//
// Sign-up requires email verification, so the seeder flips email_verified
// directly in DATABASE_URL. Never point this at a database you care about.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { Client } = require(
  require.resolve('pg', { paths: [require.resolve('@prisma/adapter-pg')] }),
);

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : def;
};
const BASE = arg('base', `http://localhost:${process.env.PORT ?? 3100}`);
const COUNT = Number(arg('businesses', 50));
const CONCURRENCY = Number(arg('concurrency', 8));
// --items N (N > 12): pad each menu to N items with one CSV import (the
// CAT-4 300-item benchmark, docs/benchmarks/2026-10-24-catalog-rows.md).
const ITEMS = Number(arg('items', 12));
const OUT = arg('out', new URL('./fixtures.json', import.meta.url));
const ORIGIN = (process.env.FRONTEND_URL ?? 'http://localhost:5173').split(',')[0];
const PASSWORD = 'bench-Password-123';
const RUN = Date.now().toString(36);

// pos_test is the agents' throwaway test database (never the dev DB `pos`).
if (!/bench|\/pos_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Refusing to seed: DATABASE_URL does not look like a bench database.');
  process.exit(1);
}

const ipFor = (i) => `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${(i & 255) + 1}`;

async function call(ip, method, path, body, cookie) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'x-forwarded-for': ip,
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  if (!res.ok) {
    throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  }
  return { json, res };
}

const CATEGORIES = {
  Starters: [['Paneer Tikka', 249], ['Veg Spring Roll', 179], ['Chicken 65', 269], ['Masala Fries', 149]],
  Mains: [['Butter Chicken', 349], ['Dal Makhani', 279], ['Veg Biryani', 299], ['Chicken Biryani', 359]],
  Drinks: [['Masala Chai', 49], ['Cold Coffee', 129], ['Fresh Lime Soda', 89], ['Mango Lassi', 109]],
};

async function seedOne(i, db) {
  const ip = ipFor(i);
  const email = `bench+${RUN}-${i}@example.test`;

  await call(ip, 'POST', '/api/auth/sign-up/email', {
    name: `Bench Owner ${i}`,
    email,
    password: PASSWORD,
  });
  await db.query('UPDATE users SET email_verified = true WHERE email = $1', [email]);
  const { res } = await call(ip, 'POST', '/api/auth/sign-in/email', { email, password: PASSWORD });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');

  const { json: created } = await call(
    ip,
    'POST',
    '/api/v1/business',
    {
      name: `Bench Kitchen ${RUN} ${i}`,
      type: 'restaurant',
      address: { country: 'IN' },
      contact: {},
      settings: { timezone: 'Asia/Kolkata', currency: 'INR', taxRate: '5' },
    },
    cookie,
  );
  const { id: businessId, slug } = created.business;
  const biz = `/api/v1/business/${businessId}`;

  // The menu is one JSON row per business; writes are serialised on purpose.
  for (const [category, items] of Object.entries(CATEGORIES)) {
    const { json: cat } = await call(ip, 'POST', `${biz}/menu/categories`, { name: category }, cookie);
    for (const [name, price] of items) {
      await call(ip, 'POST', `${biz}/menu/items`, { name, price, categoryId: cat.category.id }, cookie);
    }
  }

  if (ITEMS > 12) {
    const extra = Array.from({ length: ITEMS - 12 }, (_, k) => ({
      name: `Bench dish ${k + 1}`,
      price: 50 + ((k * 37) % 400),
      category: `Bench ${String.fromCharCode(65 + (k % 10))}`,
      description: `House special number ${k + 1}`,
    }));
    for (let k = 0; k < extra.length; k += 500) {
      await call(ip, 'POST', `${biz}/menu/import`, { items: extra.slice(k, k + 500) }, cookie);
    }
  }

  await call(ip, 'POST', `${biz}/features/enable`, { featureKey: 'qr-ordering' }, cookie);
  await call(
    ip,
    'PUT',
    `${biz}/ordering/settings`,
    { selfOrderEnabled: true, qrRequireSeated: false },
    cookie,
  );
  const { json: t } = await call(ip, 'POST', `${biz}/tables/bulk`, { count: 20 }, cookie);
  const { json: menu } = await call(ip, 'GET', `${biz}/menu`, undefined, cookie);

  return {
    businessId,
    slug,
    ip,
    cookie,
    items: menu.items
      .filter((it) => it.isAvailable !== false)
      .map((it) => ({ id: it.id, name: it.name, price: Number(it.price) })),
    tables: t.tables.map((tb) => ({ id: tb.id, number: tb.tableNumber ?? tb.number })),
  };
}

const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const started = Date.now();
const fixtures = [];
const failures = [];
let next = 0;
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < COUNT) {
      const i = next++;
      try {
        fixtures.push(await seedOne(i, db));
        if (fixtures.length % 10 === 0) console.log(`seeded ${fixtures.length}/${COUNT}`);
      } catch (e) {
        failures.push(`#${i}: ${e.message}`);
      }
    }
  }),
);
await db.end();

writeFileSync(OUT, JSON.stringify({ base: BASE, origin: ORIGIN, run: RUN, seededAt: new Date().toISOString(), businesses: fixtures }, null, 2));
console.log(`seeded ${fixtures.length}/${COUNT} businesses in ${((Date.now() - started) / 1000).toFixed(1)}s -> ${OUT}`);
if (failures.length) {
  console.error(`${failures.length} failed:\n${failures.slice(0, 10).join('\n')}`);
  process.exit(1);
}
