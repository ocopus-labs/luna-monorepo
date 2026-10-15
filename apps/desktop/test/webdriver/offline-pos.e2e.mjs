#!/usr/bin/env node
/**
 * OFF-04 offline E2E in the real Windows app (Tauri WebDriver): the native
 * SQLCipher store, the CNG device key, Credential Manager and the Rust PIN
 * vault, not the browser test doubles. Run by hand on Windows (CI: the
 * `desktop` job once it has a test API):
 *
 *   1. An API on pos_test with FRONTEND_URL / NATIVE_APP_ORIGINS including
 *      http://tauri.localhost, MAIL_DELIVERY=off.
 *   2. The SPA built for it, then a debug app with its own keystore names so
 *      it never touches a real install on the same Windows account:
 *        PUBLIC_API_BASE=<api> pnpm --filter web build:spa
 *        OCOPUS_KEYRING_SERVICE=com.ocopuslabs.luna.e2e \
 *        OCOPUS_DEVICE_KEY_NAME=OcopusLuna-DeviceKey-e2e \
 *        node node_modules/@tauri-apps/cli/tauri.js build --debug --no-bundle \
 *          --config '{"identifier":"com.ocopuslabs.luna.e2e", …desktopConfig}'
 *   3. tauri-driver (cargo install tauri-driver) with msedgedriver matching
 *      the WebView2 runtime: `tauri-driver --native-driver <msedgedriver.exe>`.
 *   4. TAURI_E2E_APP=<…/target/debug/Luna.exe> TAURI_E2E_API=<api>
 *      TAURI_E2E_DATABASE_URL=<pos_test> TAURI_E2E_API_CTL=<script that
 *      stops/starts the API: `stop` | `start`> node offline-pos.e2e.mjs
 *
 * The flow: an owner and a menu through the API; the app pairs as a shared
 * counter, the owner signs in on it and sets a device PIN; the Owner home
 * opens (never the till) and the device saves what the till needs. The API
 * goes away (the till can't reach it); the app is restarted cold, unlocked
 * with the PIN, and sells a dine-in order offline (a signed command in the
 * SQLCipher outbox, the KOT through the printer bridge). The API comes
 * back: the outbox drains, and the server has the order once, with the
 * device's reference.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const DRIVER = process.env.TAURI_DRIVER_URL ?? 'http://127.0.0.1:4444';
const APP = process.env.TAURI_E2E_APP;
const API = process.env.TAURI_E2E_API ?? 'http://localhost:3103';
// The owner's own calls come from the web app's origin (FRONTEND_URL), as a
// manager's browser would; the app's origin is a native one (bearer only).
const OWNER_ORIGIN = process.env.TAURI_E2E_OWNER_ORIGIN ?? 'http://localhost:5203';
const DB_URL = process.env.TAURI_E2E_DATABASE_URL ?? '';
const CTL = process.env.TAURI_E2E_API_CTL;
const PASSWORD = 'qa-e2e-pass-2026';
const PIN = '482915';
if (!APP || !/\/pos_test(\?|$)/.test(DB_URL) || !CTL) {
  console.error('Set TAURI_E2E_APP, TAURI_E2E_API_CTL and a pos_test TAURI_E2E_DATABASE_URL.');
  process.exit(2);
}
const require = createRequire(import.meta.url);
const pg = require('pg');
const log = (s) => console.log(`tauri-e2e: ${s}`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── A tiny W3C WebDriver client ──────────────────────────────────────────
async function wd(method, path, body) {
  const res = await fetch(`${DRIVER}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.value?.error) {
    throw new Error(
      `${method} ${path}: ${json.value?.error ?? res.status} ${json.value?.message ?? ''}`,
    );
  }
  return json.value;
}
let sid = null;
async function startApp() {
  const s = await wd('POST', '/session', {
    capabilities: { alwaysMatch: { 'tauri:options': { application: APP } } },
  });
  sid = s.sessionId;
  await wait(3000);
}
async function quitApp() {
  if (sid) await wd('DELETE', `/session/${sid}`).catch(() => undefined);
  sid = null;
}
const js = (script, ...args) => wd('POST', `/session/${sid}/execute/sync`, { script, args });
/** Poll a page expression until it's truthy. */
async function until(expr, what, timeout = 30_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await js(`try { return (${expr}); } catch (e) { return null; }`).catch(() => null);
    if (v) return v;
    if (Date.now() > end) {
      const url = await js('return location.href').catch(() => '?');
      throw new Error(`timed out waiting for ${what} (at ${url})`);
    }
    await wait(300);
  }
}
const go = (path) => js(`location.assign(${JSON.stringify(path)})`);
/** Fill the input labelled `label` (as a person typing: input events). */
const fill = (label, value) =>
  js(
    `const [label, value] = arguments;
     const l = [...document.querySelectorAll('label')].find((x) => x.textContent.trim().startsWith(label));
     const el = (l && (l.control || document.getElementById(l.htmlFor))) || document.querySelector('[aria-label="' + label + '"]');
     if (!el) throw new Error('no field ' + label);
     const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
     el.focus(); set.call(el, value);
     el.dispatchEvent(new Event('input', { bubbles: true }));
     el.dispatchEvent(new Event('change', { bubbles: true }));
     return true;`,
    label,
    value,
  );
/** Click the button (or link) whose accessible text matches `text` (regex source). */
const click = (text, scope = 'document') =>
  js(
    `const re = new RegExp(arguments[0]);
     const root = ${scope};
     const el = [...root.querySelectorAll('button, a, [role="button"], [role="menuitem"]')]
       .filter((b) => !b.disabled && b.offsetParent !== null)
       .find((b) => re.test((b.getAttribute('aria-label') || b.textContent || '').trim()));
     if (!el) throw new Error('no button ' + arguments[0]);
     el.click(); return true;`,
    text,
  );
async function clickWhen(text, what, scope) {
  await until(
    `[...(${scope ?? 'document'}).querySelectorAll('button, a, [role="button"], [role="menuitem"]')].some((b) => !b.disabled && b.offsetParent !== null && new RegExp(${JSON.stringify(text)}).test((b.getAttribute('aria-label') || b.textContent || '').trim()))`,
    what,
  );
  await click(text, scope);
}
async function enterPin(pin) {
  await until(`document.querySelector('[data-device-lock]')`, 'the lock screen', 40_000);
  for (const d of pin)
    await clickWhen(
      `^${d}$`,
      `PIN key ${d}`,
      `document.querySelector('[role="group"][aria-label="PIN keypad"]')`,
    );
}
/**
 * The page starts again with the native process alive (its SQLCipher store,
 * keys and PIN state; the WebView profile too). msedgedriver gives every new
 * session a fresh WebView profile, which a real restart never does, so the
 * cold start is a reload: the page boots from nothing, the API unreachable.
 * The app is locked first, as after a restart.
 */
async function coldStart(path) {
  await js(`location.assign(${JSON.stringify(path)})`);
  await wait(3000);
  // No printer on the test machine: the KOT would open the system print
  // dialog (the browser-print fallback) and block the page. Count instead.
  await js('window.__prints = 0; window.print = () => { window.__prints += 1; }; return true;');
  const locked = await js(`return !!document.querySelector('[data-device-lock]')`).catch(
    () => false,
  );
  if (!locked) {
    // Lock as the app does on start (the PIN unlock is part of the flow).
    await clickWhen('Switch person|Unlock with PIN|Lock', 'lock', 'document').catch(
      () => undefined,
    );
  }
}

// ── The owner, through the API ───────────────────────────────────────────
const db = new pg.Client({ connectionString: DB_URL });
async function auth(path, body) {
  return fetch(`${API}/api/auth${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: OWNER_ORIGIN },
    body: JSON.stringify(body),
  });
}
let cookie = '';
async function owner(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      origin: OWNER_ORIGIN,
      cookie,
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}
function ctl(cmd) {
  const r = spawnSync(CTL, [cmd], { stdio: 'inherit', shell: true });
  if (r.status !== 0) throw new Error(`API ${cmd} failed`);
}
async function apiUp(up) {
  const end = Date.now() + 90_000;
  for (;;) {
    const ok = await fetch(`${API}/health/live`)
      .then((r) => r.ok)
      .catch(() => false);
    if (ok === up) return;
    if (Date.now() > end) throw new Error(`API not ${up ? 'up' : 'down'}`);
    await wait(1000);
  }
}

async function main() {
  await db.connect();
  const [{ d }] = (await db.query('select current_database() as d')).rows;
  if (d !== 'pos_test') throw new Error('not pos_test');

  const email = `qa.e2e+off04-tauri-${Date.now()}@example.test`;
  await auth('/sign-up/email', { name: 'QA Tauri Till', email, password: PASSWORD });
  await auth('/email-otp/send-verification-otp', { email, type: 'email-verification' });
  let otp = '';
  for (let i = 0; i < 20 && !otp; i++) {
    const rows = (
      await db.query(
        'select value from verification where identifier = $1 order by "createdAt" desc limit 1',
        [`email-verification-otp-${email}`],
      )
    ).rows;
    otp = rows[0]?.value.split(':')[0] ?? '';
    if (!otp) await wait(250);
  }
  await auth('/email-otp/verify-email', { email, otp });
  const s = await auth('/sign-in/email', { email, password: PASSWORD });
  cookie = s.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  await owner('POST', '/api/v1/users/consent', {
    consents: [
      { type: 'essential', granted: true },
      { type: 'data_processing', granted: true },
      { type: 'analytics', granted: false },
      { type: 'marketing', granted: false },
    ],
    version: '1.0',
  });
  const created = await owner('POST', '/api/v1/business', {
    name: 'QA Tauri Till',
    type: 'restaurant',
    address: { country: 'IN', city: 'Bengaluru', state: 'KA' },
    contact: { phone: '+919800000000' },
    settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
  });
  const business = created.business ?? created;
  const base = `/api/v1/business/${business.id}`;
  const cat = await owner('POST', `${base}/menu/categories`, {
    name: 'Mains',
    requiresKitchen: true,
  });
  await owner('POST', `${base}/menu/items`, {
    name: 'Masala dosa',
    price: 120,
    categoryId: (cat.category ?? cat).id,
  });
  const tenant = `/${business.type}/${business.slug}`;
  log(`owner ${email}, business ${business.slug}`);

  // ── Pair, sign in, PIN ──────────────────────────────────────────────────
  await startApp();
  const { code } = await owner('POST', `${base}/devices/pair`, {
    mode: 'counter',
    name: 'Tauri till',
  });
  await go('/pair');
  await until(
    `[...document.querySelectorAll('label')].some((l) => l.textContent.trim() === 'Pairing code')`,
    'the pairing form',
  );
  await fill('Pairing code', code);
  await clickWhen('^Pair$', 'Pair');
  await clickWhen('^Continue to sign in$', 'Continue to sign in');
  await until(`location.pathname === '/login'`, 'the login page');
  await until(
    `[...document.querySelectorAll('label')].some((l) => l.textContent.trim() === 'Email')`,
    'the login form',
  );
  await fill('Email', email);
  await fill('Password', PASSWORD);
  await clickWhen('^Sign in$', 'Sign in');
  await until(`!location.pathname.startsWith('/login')`, 'signed in', 40_000);
  if ((await js('return location.pathname')) === '/consent') {
    await clickWhen('^Agree and continue$', 'consent');
  }
  await go('/device/offline-pin');
  await until(`document.querySelector('#pin input[type="password"]')`, 'the PIN form');
  await js(
    `const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
     const a = document.querySelector('#pin input[type="password"]');
     a.focus(); set.call(a, arguments[0]); a.dispatchEvent(new Event('input', { bubbles: true }));
     return true;`,
    PIN,
  );
  await fill('Type it again', PIN);
  await clickWhen('^Save PIN$', 'Save PIN');
  await until(
    `document.querySelector('[data-offline-access="ready"]')`,
    'the offline grant',
    40_000,
  );
  log('paired, signed in, PIN set, grant stored');

  // The Owner home only: the device saves the menu in the background.
  await go(`${tenant}/dashboard`);
  await wait(8000);
  await go('/dashboard/device');
  await until(
    `document.querySelector('[data-offline-readiness="ready"]')`,
    'Ready for offline',
    60_000,
  );
  log('ready for offline without opening the till');

  // ── The API goes away; a cold start; sell offline ───────────────────────
  ctl('stop');
  await apiUp(false);
  await coldStart(`${tenant}/pos`);
  if (await js(`return !!document.querySelector('[data-device-lock]')`).catch(() => false)) {
    await enterPin(PIN);
  }
  await until(
    `[...document.querySelectorAll('[data-tile-button]')].some((t) => t.textContent.includes('Masala dosa'))`,
    'the saved menu',
    40_000,
  );
  // After the PIN unlock the page reloaded: stub the print dialog again.
  await js('window.__prints = 0; window.print = () => { window.__prints += 1; }; return true;');
  await until(
    `document.querySelector('[data-sync-indicator^="offline"]')`,
    'the offline indicator',
    40_000,
  );
  await js(
    `[...document.querySelectorAll('[data-tile-button]')].find((t) => t.textContent.includes('Masala dosa')).click(); return true;`,
  );
  // Takeaway: charge, record cash.
  await clickWhen('^Order type', 'Order type', `document.querySelector('[aria-label="Order"]')`);
  await clickWhen('^Takeaway$', 'Takeaway');
  await clickWhen('^Charge', 'Charge', `document.querySelector('[aria-label="Order"]')`);
  await until(`document.querySelector('[data-offline-cash]')`, 'the cash panel');
  await clickWhen(
    '^Record .* cash$',
    'Record cash',
    `document.querySelector('[data-offline-cash]')`,
  );
  await until(
    `Number(document.querySelector('[data-sync-indicator]')?.getAttribute('data-sync-pending') ?? 0) >= 3`,
    'commands waiting in the native outbox',
  );
  log('sold offline: order + KOT + cash waiting in the SQLCipher outbox');

  // A restart while offline: the native store kept them.
  await coldStart(`${tenant}/pos`);
  if (await js(`return !!document.querySelector('[data-device-lock]')`).catch(() => false)) {
    await enterPin(PIN);
  }
  await until(
    `Number(document.querySelector('[data-sync-indicator]')?.getAttribute('data-sync-pending') ?? 0) >= 3`,
    'the outbox after a restart',
    40_000,
  );

  // ── The API comes back: everything sends once ───────────────────────────
  ctl('start');
  await apiUp(true);
  await until(
    `document.querySelector('[data-sync-indicator="live"][data-sync-pending="0"]')`,
    'the outbox drained',
    120_000,
  );
  const orders = await owner('GET', `${base}/orders?limit=10`);
  const list = orders.orders ?? orders.data ?? [];
  if (list.length !== 1) throw new Error(`expected 1 order, got ${list.length}`);
  const order = await owner('GET', `${base}/orders/${list[0].id}`);
  const o = order.order ?? order;
  if (!/^[A-Z]{1,2}-\d{4}$/.test(o.offlineRef ?? ''))
    throw new Error(`no device reference: ${o.offlineRef}`);
  const cmds = (
    await db.query('select kind from sync_commands where restaurant_id = $1 order by seq', [
      business.id,
    ])
  ).rows.map((r) => r.kind);
  log(
    `server: order ${o.orderNumber} ref ${o.offlineRef}, ${o.paymentStatus}; commands ${cmds.join(', ')}`,
  );
  if (new Set(cmds).size < 3) throw new Error('missing commands');
  log('PASS');
}

main()
  .catch(async (e) => {
    console.error(e);
    process.exitCode = 1;
    // Evidence for the failure: a screenshot and the page text.
    if (sid && process.env.TAURI_E2E_SHOT) {
      const png = await wd('GET', `/session/${sid}/screenshot`).catch(() => null);
      if (png)
        (await import('node:fs')).writeFileSync(
          process.env.TAURI_E2E_SHOT,
          Buffer.from(png, 'base64'),
        );
      const text = await js('return document.body.innerText.slice(0, 1500)').catch(() => '');
      console.error(text);
    }
  })
  .finally(async () => {
    await quitApp();
    await db.end().catch(() => undefined);
  });
