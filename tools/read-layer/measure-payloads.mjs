#!/usr/bin/env node
/**
 * READ-00 measurement harness (read-layer-brief §3, §7.7, §10): the real sizes
 * of the class-A reads for one business, plus image bytes per preset, read
 * through the API only (never the database). Run it against staging with a
 * staff session that can see the business, and paste the table into the brief.
 *
 *   API_BASE=https://api.staging.example \
 *   LUNA_COOKIE='better-auth.session_token=…'   # or LUNA_BEARER=<token>
 *   BUSINESS_ID=<uuid> \
 *   [CLOUDINARY_CLOUD=<cloud>] [IMAGE_SAMPLE=10] \
 *   node tools/read-layer/measure-payloads.mjs [--json]
 *
 * The session value is read from the environment and never printed. Output:
 * per endpoint, the raw JSON bytes, gzip bytes, item count and the class-A
 * leak checks (cost keys in the menu, customer contact keys in orders); then
 * for a sample of menu photos, bytes of the stored original vs each preset at
 * 1x/2x, and the delivery headers (CORS, Cache-Control, Vary, Timing-Allow).
 */
import { gzipSync } from 'node:zlib';

const env = process.env;
const API = (env.API_BASE ?? '').replace(/\/+$/, '');
const BUSINESS = env.BUSINESS_ID ?? '';
const JSON_OUT = process.argv.includes('--json');
if (!API || !BUSINESS || (!env.LUNA_COOKIE && !env.LUNA_BEARER)) {
  console.error('Set API_BASE, BUSINESS_ID and LUNA_COOKIE or LUNA_BEARER.');
  process.exit(2);
}

const headers = { accept: 'application/json' };
if (env.LUNA_COOKIE) headers.cookie = env.LUNA_COOKIE;
if (env.LUNA_BEARER) headers.authorization = `Bearer ${env.LUNA_BEARER}`;

const ENDPOINTS = [
  ['menu', `/api/v1/business/${BUSINESS}/menu`],
  ['favorites', `/api/v1/business/${BUSINESS}/menu/favorites`],
  ['tables', `/api/v1/business/${BUSINESS}/tables`],
  ['floor-areas', `/api/v1/business/${BUSINESS}/floor-areas`],
  ['open-orders / KDS (orders/active)', `/api/v1/business/${BUSINESS}/orders/active`],
  ['kitchen-stations', `/api/v1/business/${BUSINESS}/kitchen-stations`],
  ['stock-states', `/api/v1/business/${BUSINESS}/inventory/stock-states`],
  ['sync-state', `/api/v1/business/${BUSINESS}/sync-state`],
];

const COST_KEYS = /"(foodCost|costPerUnit|ingredients|avgCost\w*|lastCost\w*|unitCost)"\s*:/;
const PII_KEYS = /"(customerInfo|deliveryAddress|trackingToken|customerPhone|customerEmail)"\s*:/;

function count(body) {
  if (Array.isArray(body)) return body.length;
  if (body && typeof body === 'object') {
    for (const k of ['items', 'orders', 'tables', 'areas', 'stations', 'states', 'favorites']) {
      if (Array.isArray(body[k])) return body[k].length;
    }
  }
  return null;
}

async function measure([name, path]) {
  const started = performance.now();
  const res = await fetch(API + path, { headers });
  const text = await res.text();
  const ms = Math.round(performance.now() - started);
  if (!res.ok) return { name, status: res.status, ms };
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return {
    name,
    status: res.status,
    ms,
    rawBytes: Buffer.byteLength(text),
    gzipBytes: gzipSync(text).byteLength,
    count: count(body),
    costKeys: COST_KEYS.test(text),
    piiKeys: PII_KEYS.test(text),
    cacheControl: res.headers.get('cache-control'),
    body,
  };
}

const PRESETS = {
  thumb: ['c_fill,g_auto,h_64,w_64/f_auto,q_auto', 'c_fill,g_auto,h_128,w_128/f_auto,q_auto'],
  tile: ['ar_4:3,c_fill,g_auto,w_240/f_auto,q_auto', 'ar_4:3,c_fill,g_auto,w_480/f_auto,q_auto'],
  hero: ['c_fill,g_auto,h_320,w_320/f_auto,q_auto', 'c_fill,g_auto,h_640,w_640/f_auto,q_auto'],
};
const ACCEPT = 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8';

async function imageBytes(url) {
  const res = await fetch(url, { headers: { accept: ACCEPT } });
  const buf = Buffer.from(await res.arrayBuffer());
  return {
    status: res.status,
    bytes: buf.byteLength,
    type: res.headers.get('content-type'),
    acao: res.headers.get('access-control-allow-origin'),
    cacheControl: res.headers.get('cache-control'),
    vary: res.headers.get('vary'),
    timingAllow: res.headers.get('timing-allow-origin'),
  };
}

function withPreset(url, t) {
  const m = /^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(?:.*?\/)?(v\d+\/.+)$/.exec(url);
  return m ? `${m[1]}${t}/${m[2]}` : null;
}

async function images(menu) {
  const cloud = env.CLOUDINARY_CLOUD;
  const sample = Number(env.IMAGE_SAMPLE ?? 10);
  const urls = (menu?.items ?? [])
    .map((i) => i.image)
    .filter((u) => typeof u === 'string' && (!cloud || u.includes(`/${cloud}/image/upload/`)))
    .slice(0, sample);
  const rows = [];
  for (const url of urls) {
    const row = { original: await imageBytes(url) };
    for (const [preset, [x1, x2]] of Object.entries(PRESETS)) {
      row[`${preset}@1x`] = await imageBytes(withPreset(url, x1));
      row[`${preset}@2x`] = await imageBytes(withPreset(url, x2));
    }
    rows.push(row);
  }
  return rows;
}

const kb = (n) => (n === undefined ? '—' : `${(n / 1024).toFixed(1)} KB`);
const results = [];
for (const ep of ENDPOINTS) results.push(await measure(ep));
const menu = results.find((r) => r.name === 'menu')?.body;
const imageRows = await images(menu);

if (JSON_OUT) {
  console.log(
    JSON.stringify(
      { measuredAt: new Date().toISOString(), endpoints: results.map(({ body, ...r }) => r), images: imageRows },
      null,
      2,
    ),
  );
} else {
  console.log(`\nClass-A reads (${new Date().toISOString()})\n`);
  console.log('| Read | Status | Items | Raw | Gzip | ms | Cost keys | PII keys | Cache-Control |');
  console.log('|---|---|---|---|---|---|---|---|---|');
  for (const r of results) {
    console.log(
      `| ${r.name} | ${r.status} | ${r.count ?? '—'} | ${kb(r.rawBytes)} | ${kb(r.gzipBytes)} | ${r.ms} | ${r.costKeys ? 'YES' : 'no'} | ${r.piiKeys ? 'YES' : 'no'} | ${r.cacheControl ?? '—'} |`,
    );
  }
  const total = results.reduce((s, r) => s + (r.rawBytes ?? 0), 0);
  console.log(`\nTotal raw: ${kb(total)}`);
  if (imageRows.length) {
    const avg = (k) => imageRows.reduce((s, r) => s + (r[k]?.bytes ?? 0), 0) / imageRows.length;
    console.log(`\nImages (${imageRows.length} menu photos, averages)\n`);
    console.log('| Variant | Avg bytes | Ratio vs original |');
    console.log('|---|---|---|');
    const base = avg('original');
    for (const k of Object.keys(imageRows[0])) {
      const a = avg(k);
      console.log(`| ${k} | ${kb(a)} | ${base ? (base / Math.max(a, 1)).toFixed(1) + '×' : '—'} |`);
    }
    const h = imageRows[0]['tile@1x'];
    console.log(
      `\nDelivery headers (tile@1x): ACAO=${h.acao} · Cache-Control=${h.cacheControl} · Vary=${h.vary} · Timing-Allow-Origin=${h.timingAllow}`,
    );
  }
}
