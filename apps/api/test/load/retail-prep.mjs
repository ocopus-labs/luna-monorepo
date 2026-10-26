// RX-41 pilot-readiness load test: fixtures for `retail.js` from the Trendz
// retail demo (`seed:retail-demo --variants=20000`, docs/runbooks/retail-demo-seed.md).
//
//   node --env-file=<bench env> test/load/retail-prep.mjs [--base http://localhost:3321] [--ns rx41]
//
// pos_test only (refuses any other database). It
//   1. opens the 8 stores and the DC all day, every day (the seed leaves them
//      on 10:30–21:30, and a run at night would get "closed" refusals);
//   2. signs in, per store, both cashiers (one till each) and the manager,
//      plus the owner (HQ reads, GRN, transfers, price edits);
//   3. gives 4 customers per store a credit limit (on-account sales), turns
//      the `promotions` feature on (the demo leaves it off) and creates a
//      10 % scheme on Kids at each store if there is none;
//   4. writes `retail-fixtures.json` (gitignored): per store its tills, a
//      sample of its variants (barcode, item, price), customers and
//      salespeople; the DC's supplier and stock lines for GRNs/transfers.
// Never prints the database URL or a cookie.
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
const BASE = arg('base', `http://localhost:${process.env.PORT ?? 3321}`);
const OUT = arg('out', new URL('./retail-fixtures.json', import.meta.url));
const SAMPLE = Number(arg('sample', 4000));
const ORIGIN = (process.env.FRONTEND_URL ?? 'http://localhost:5173').split(',')[0];
const PASSWORD = process.env.RETAIL_DEMO_PASSWORD?.trim() || 'Trendz@Demo2026';
// The seed's RETAIL_DEMO_NS copy: slugs and emails start `trendz<ns>`.
const NS = arg('ns', process.env.RETAIL_DEMO_NS ?? '');
const PREFIX = `trendz${NS}`;

if (!/\/pos_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Refusing: DATABASE_URL is not the pos_test database.');
  process.exit(1);
}

const STORES = [
  ['andheri', 'andheri'],
  ['bandra', 'bandra'],
  ['thane', 'thane'],
  ['punefc', 'pune-fc'],
  ['punephoenix', 'pune-phoenix'],
  ['nashik', 'nashik'],
  ['nagpur', 'nagpur'],
  ['ahmedabad', 'ahmedabad'],
].map(([key, slug]) => [key, `${PREFIX}-${slug}`]);
const OPEN_ALL_WEEK = Object.fromEntries(
  ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d) => [
    d,
    { open: '00:00', close: '23:59', isClosed: false },
  ]),
);
const ipFor = (i) => `10.41.${i}.1`;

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
  if (!res.ok) throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, ':id')} -> ${res.status} ${text.slice(0, 200)}`);
  return { json, res };
}

async function signIn(ip, email) {
  // Better Auth limits sign-ins per client: wait and retry on 429.
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      ({ res } = await call(ip, 'POST', '/api/auth/sign-in/email', { email, password: PASSWORD }));
      break;
    } catch (e) {
      if (!String(e.message).includes('-> 429') || attempt >= 12) throw e;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  const cookies = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  if (!cookies.length) throw new Error(`no session cookie for a demo user`);
  return cookies.join('; ');
}

const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  const slugs = [...STORES.map(([, s]) => s), `${PREFIX}-dc`];
  const { rows: outlets } = await db.query(
    `SELECT id, slug, settings FROM businesses WHERE slug = ANY($1)`,
    [slugs],
  );
  const bySlug = new Map(outlets.map((o) => [o.slug, o]));
  const dc = outlets.find((o) => o.slug === `${PREFIX}-dc`) ?? null;
  if (bySlug.size < STORES.length || !dc) {
    throw new Error(`Trendz demo not seeded (found ${bySlug.size} outlets): run seed:retail-demo --variants=20000 first.`);
  }
  for (const o of outlets) {
    await db.query(
      `UPDATE businesses SET settings = jsonb_set(COALESCE(settings::jsonb, '{}'::jsonb), '{businessHours}', $2::jsonb) WHERE id = $1`,
      [o.id, JSON.stringify(OPEN_ALL_WEEK)],
    );
  }
  const { rows: fr } = await db.query(`SELECT id FROM franchises WHERE slug = $1`, [`${PREFIX}-fashion`]);
  const ownerIp = '10.41.200.1';
  const owner = await signIn(ownerIp, `${PREFIX}.owner@example.test`);

  const stores = [];
  for (const [i, [key, slug]] of STORES.entries()) {
    const o = bySlug.get(slug);
    const ip = ipFor(i + 1);
    const tills = [];
    for (const n of [1, 2]) {
      const email = `${PREFIX}.${key}.cashier${n}@example.test`;
      const cookie = await signIn(ip, email);
      const { rows } = await db.query(`SELECT id FROM users WHERE email = $1`, [email]);
      tills.push({ cookie, userId: rows[0].id });
    }
    const manager = await signIn(ip, `${PREFIX}.${key}.manager@example.test`);
    const { rows: variants } = await db.query(
      `SELECT v.id, v.item_id AS "itemId", i.name, v.barcode,
              COALESCE(v.price, i.price)::float AS price,
              (v.item_id LIKE 'tz-load-%') AS filler
         FROM catalogs c
         JOIN catalog_variants v ON v.catalog_id = c.id
         JOIN catalog_items i ON i.catalog_id = c.id AND i.id = v.item_id
        WHERE c.business_id = $1 AND v.barcode IS NOT NULL AND i.archived_at IS NULL
        ORDER BY random() LIMIT $2`,
      [o.id, SAMPLE],
    );
    const { rows: total } = await db.query(
      `SELECT count(*)::int AS n FROM catalog_variants v JOIN catalogs c ON c.id = v.catalog_id WHERE c.business_id = $1`,
      [o.id],
    );
    const { rows: custs } = await db.query(
      `SELECT id FROM customers WHERE business_id = $1 AND status = 'active' ORDER BY created_at LIMIT 4`,
      [o.id],
    );
    for (const c of custs) {
      await call(ip, 'PATCH', `/api/v1/business/${o.id}/receivables/customers/${c.id}/credit`, { creditLimit: 500000, creditDays: 30 }, manager);
    }
    // Schemes (RX-21/22) are a feature the demo leaves off: the owner turns
    // it on (through the API, so its access cache is invalidated).
    const promosPath = `/api/v1/business/${o.id}/promotions`;
    let promos;
    try {
      ({ json: promos } = await call(ip, 'GET', promosPath, undefined, manager));
    } catch (e) {
      if (!String(e.message).includes('FEATURE_DISABLED')) throw e;
      const feature = `/api/v1/business/${o.id}/features`;
      await call(ownerIp, 'POST', `${feature}/disable`, { featureKey: 'promotions' }, owner).catch(() => undefined);
      await call(ownerIp, 'POST', `${feature}/enable`, { featureKey: 'promotions' }, owner);
      ({ json: promos } = await call(ip, 'GET', promosPath, undefined, manager));
    }
    const list = promos.promotions ?? promos.schemes ?? promos.items ?? [];
    if (!list.some((p) => p.name === 'RX-41 Kids 10%')) {
      await call(ip, 'POST', `/api/v1/business/${o.id}/promotions`, {
        name: 'RX-41 Kids 10%',
        kind: 'percent_off',
        value: 10,
        target: { categoryIds: ['tz-c-kids'] },
      }, manager);
    }
    stores.push({
      key,
      businessId: o.id,
      ip,
      tills,
      manager,
      salesStaff: tills.map((t) => t.userId),
      customers: custs.map((c) => c.id),
      variantCount: total[0].n,
      variants,
    });
    console.log(`  ${slug}: ${total[0].n} variants, ${custs.length} credit customers`);
  }

  const { rows: sup } = await db.query(
    `SELECT id FROM suppliers WHERE business_id = $1 ORDER BY created_at LIMIT 1`,
    [dc.id],
  );
  const { rows: dcLines } = await db.query(
    `SELECT v.id AS "variantId", v.item_id AS "catalogItemId", COALESCE(v.price, i.price)::float AS price
       FROM catalogs c
       JOIN catalog_variants v ON v.catalog_id = c.id
       JOIN catalog_items i ON i.catalog_id = c.id AND i.id = v.item_id
      WHERE c.business_id = $1 AND v.item_id NOT LIKE 'tz-load-%'
      ORDER BY random() LIMIT 300`,
    [dc.id],
  );
  const fixtures = {
    base: BASE,
    origin: ORIGIN,
    franchiseId: fr[0]?.id ?? null,
    owner: { cookie: owner, ip: ownerIp },
    dc: { businessId: dc.id, supplierId: sup[0]?.id ?? null, lines: dcLines },
    stores,
  };
  writeFileSync(OUT, JSON.stringify(fixtures));
  console.log(`Wrote ${stores.length} stores, ${stores.length * 2} tills.`);
} finally {
  await db.end();
}
