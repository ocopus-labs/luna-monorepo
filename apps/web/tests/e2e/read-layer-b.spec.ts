import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import pg from 'pg';
import { member, owner, type Owner } from './catalog-fixtures';
import { seedPosMenu, type PosMenuSeed } from './pos-fixtures';
import { BASE_URL, grantFeatures, passConsent, settle, signIn } from './support';

// Client read layer part B (READ-02..05), against the real local API on
// pos_test:
// - warm boot: the POS paints the menu from the device before the network
//   answers (the menu read is held back);
// - a STAFF member's store holds no cost fields and no guest data (decrypted
//   with the user's own key, the way the app reads it);
// - sign-out wipes the store and the user's value key;
// - reconnect catch-up asks sync-state and refetches only the families
//   whose versions moved (plus the volatile ones on screen).

test.describe.configure({ mode: 'serial' });

let host: Owner;
let menu: PosMenuSeed;
let staff: { email: string };

const MENU_PATH = /\/api\/v1\/business\/[^/]+\/menu$/;
const COST =
  /"(foodCost|costPerUnit|ingredients|commissionType|commissionValue|costPrice|unitCost)"\s*:/;
const PII = [
  /\+?91\s?9\d{9}/,
  /@example\.(com|org)/,
  /MG Road/i,
  /560001/,
  /Asha Rao/,
  /trk_live_/,
];

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function signedIn(context: BrowserContext, email: string): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.print = () => {};
  });
  await signIn(page, email);
  await passConsent(page);
  return page;
}

async function openTill(page: Page) {
  await page.goto(`${host.business.base}/pos`);
  await page.waitForLoadState('networkidle');
  await settle(page);
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeVisible();
}

const tile = (page: Page, name: string) =>
  page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();

interface DumpedEntry {
  ns: string;
  key: string;
  codec: string;
  plain: string | null;
  raw: string;
}

/** Every read-cache row in IndexedDB, decrypted with the user's key from `device-keys`. */
async function dumpStore(page: Page): Promise<{ entries: DumpedEntry[]; keys: string[] }> {
  return page.evaluate(async () => {
    const open = () =>
      new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('ocopus-local');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    const all = <T>(db: IDBDatabase, store: string) =>
      new Promise<T[]>((resolve, reject) => {
        const req = db.transaction(store).objectStore(store).getAll();
        req.onsuccess = () => resolve(req.result as T[]);
        req.onerror = () => reject(req.error);
      });
    const db = await open();
    const names = Array.from(db.objectStoreNames);
    if (!names.includes('entries')) return { entries: [], keys: [] };
    const rows = await all<{
      ns: string;
      key: string;
      codec: string;
      buster: string;
      payload: Uint8Array;
    }>(db, 'entries');
    const keys = await all<{ userId: string; key: CryptoKey }>(db, 'device-keys');
    const dec = new TextDecoder();
    const out = [];
    for (const r of rows) {
      let plain: string | null = null;
      if (r.codec === 'json') plain = dec.decode(r.payload);
      else {
        const userId = decodeURIComponent(r.ns.split('/')[1] ?? '');
        const k = keys.find((x) => x.userId === userId)?.key;
        if (k) {
          try {
            const aad = new TextEncoder().encode(`${r.ns}\n${r.key}\n${r.buster}`);
            plain = dec.decode(
              await crypto.subtle.decrypt(
                {
                  name: 'AES-GCM',
                  iv: r.payload.slice(0, 12) as BufferSource,
                  additionalData: aad,
                },
                k,
                r.payload.slice(12) as BufferSource,
              ),
            );
          } catch {
            plain = null;
          }
        }
      }
      out.push({ ns: r.ns, key: r.key, codec: r.codec, plain, raw: dec.decode(r.payload) });
    }
    db.close();
    return { entries: out, keys: keys.map((k) => k.userId) };
  });
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await owner('read-layer-b', 'QA Read Layer B Cafe');
  menu = await seedPosMenu(host);
  await grantFeatures(host.business.id, ['pos', 'orders', 'kds', 'menu']);
  staff = await member(host, 'read-layer-b-staff', 'staff');
  // An open order carrying every kind of guest data and legacy cost.
  const created = await host.call<{ order: { id: string } }>(
    'POST',
    `/api/v1/business/${host.business.id}/orders`,
    {
      orderType: 'takeaway',
      items: [{ menuItemId: menu.paneer, name: 'Paneer tikka', quantity: 1, basePrice: 260 }],
      idempotencyKey: `rlb-${crypto.randomUUID()}`,
    },
  );
  await db((c) =>
    c.query(
      `update orders set customer_info = $2, delivery_address = $3, delivery_notes = $4 where id = $1`,
      [
        created.order.id,
        {
          name: 'Asha Rao',
          phone: '+919812345678',
          email: 'asha@example.com',
          trackingToken: 'trk_live_x',
        },
        '12 MG Road, 560001',
        'Call Asha on +919812345678',
      ],
    ),
  );
  await db(async (c) => {
    // CAT-7a: the catalog rows are the only source, so the legacy cost is
    // planted in them (the food pack's cost, the service pack's commission).
    // The head keeps its revision (and price book); touching `updated_at`
    // moves its stamp, so no server menu cache serves the old menu.
    await c.query(
      `insert into catalog_item_food (catalog_id, item_id, food_cost)
       select c.id, $2, 41.5 from catalogs c where c.business_id = $1
       on conflict (catalog_id, item_id) do update set food_cost = excluded.food_cost`,
      [host.business.id, menu.paneer],
    );
    await c.query(
      `insert into catalog_item_service (catalog_id, item_id, commission_type, commission_value)
       select c.id, $2, 'percentage', 8 from catalogs c where c.business_id = $1
       on conflict (catalog_id, item_id) do update
         set commission_type = excluded.commission_type, commission_value = excluded.commission_value`,
      [host.business.id, menu.paneer],
    );
    await c.query(
      `update menu_items set updated_at = now() at time zone 'UTC' where business_id = $1`,
      [host.business.id],
    );
  });
});

test('warm boot: the POS paints the menu from the device before the network returns', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    const page = await signedIn(context, host.email);
    await openTill(page);
    await expect(tile(page, 'Paneer tikka')).toBeVisible();
    // The first load wrote the menu to the device (encrypted).
    await expect
      .poll(
        async () => (await dumpStore(page)).entries.filter((e) => e.key.includes('"menu"')).length,
      )
      .toBeGreaterThan(0);
    const stored = (await dumpStore(page)).entries.find(
      (e) => e.key === `["biz","${host.business.id}","menu"]`,
    );
    expect(stored?.codec).toBe('json+aesgcm');
    expect(stored?.raw).not.toContain('Paneer');
    expect(stored?.plain).toContain('Paneer tikka');

    // Reload with the menu read held back 6 s (a slow network).
    let menuAnsweredAt = 0;
    await page.route(MENU_PATH, async (route) => {
      await new Promise((r) => setTimeout(r, 6_000));
      await route.continue();
      menuAnsweredAt = Date.now();
    });
    const start = Date.now();
    await page.reload();
    await expect(tile(page, 'Paneer tikka')).toBeVisible({ timeout: 5_000 });
    const paintedAt = Date.now();
    expect(menuAnsweredAt === 0 || paintedAt < menuAnsweredAt).toBe(true);
    expect(paintedAt - start).toBeLessThan(5_500);
    await page.unroute(MENU_PATH);
  } finally {
    await context.close();
  }
});

test('a STAFF store holds no cost fields and no guest data; values are sealed', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    const page = await signedIn(context, staff.email);
    await openTill(page);
    await page.goto(`${host.business.base}/kitchen-display`);
    await page.waitForLoadState('networkidle');
    await settle(page);
    await expect
      .poll(async () => (await dumpStore(page)).entries.filter((e) => e.ns.includes('/b/')).length)
      .toBeGreaterThan(1);
    const { entries } = await dumpStore(page);
    const rc = entries.filter((e) => e.ns.endsWith('@rc'));
    expect(rc.length).toBeGreaterThan(1);
    for (const e of rc) {
      expect(e.codec, e.key).toBe('json+aesgcm');
      expect(e.plain, `${e.key} decrypts with the user's key`).not.toBeNull();
      expect(e.plain!, e.key).not.toMatch(COST);
      for (const re of PII) {
        expect(e.plain!, `${e.key} ${re}`).not.toMatch(re);
        expect(e.raw, `${e.key} raw ${re}`).not.toMatch(re);
      }
      expect(e.plain!).not.toContain('customerInfo');
      expect(e.plain!).not.toContain('deliveryAddress');
      expect(e.plain!).not.toContain('trackingToken');
    }
    // The open order is there, by id, without its guest.
    const orders = rc.find((e) => e.key.includes('open-orders') || e.key.includes('"kds"'));
    expect(orders?.plain).toContain('Paneer tikka');
    // Nothing else of ours in local/session storage carries guest data either.
    const webStorage = await page.evaluate(() =>
      JSON.stringify({ ...localStorage, ...sessionStorage }),
    );
    for (const re of PII) expect(webStorage).not.toMatch(re);
  } finally {
    await context.close();
  }
});

test('sign-out wipes the store and the user key', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    const page = await signedIn(context, staff.email);
    await openTill(page);
    await expect.poll(async () => (await dumpStore(page)).entries.length).toBeGreaterThan(0);
    expect((await dumpStore(page)).keys.length).toBe(1);
    // Account menu → Sign out.
    await page
      .getByRole('button', { name: /account|profile|user menu/i })
      .first()
      .click();
    await page.getByRole('menuitem', { name: /sign out/i }).click();
    await page.waitForURL((u) => u.pathname.startsWith('/login'));
    const after = await dumpStore(page);
    expect(after.entries.filter((e) => e.ns.startsWith('u/'))).toEqual([]);
    expect(after.keys).toEqual([]);
  } finally {
    await context.close();
  }
});

test('reconnect catch-up refetches only the families whose versions moved', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    const page = await signedIn(context, host.email);
    await openTill(page);
    await page.waitForTimeout(1_500);
    const seen: string[] = [];
    page.on('request', (r) => {
      const p = new URL(r.url()).pathname;
      if (p.includes('/api/v1/business/'))
        seen.push(p.replace(/\/business\/[^/]+/, '/business/:id'));
    });

    // 1. Offline and back with nothing changed: sync-state, the volatile
    //    families on screen, and not the menu.
    await context.setOffline(true);
    await page.waitForTimeout(3_000);
    seen.length = 0;
    await context.setOffline(false);
    await expect
      .poll(() => seen.filter((p) => p.endsWith('/sync-state')).length, { timeout: 25_000 })
      .toBeGreaterThan(0);
    await page.waitForTimeout(2_000);
    expect(seen.filter((p) => p.endsWith('/menu'))).toEqual([]);
    expect(seen.some((p) => p.endsWith('/orders/active'))).toBe(true);
    expect(
      seen.filter((p) => p.endsWith('/kitchen-stations') || p.endsWith('/floor-areas')),
    ).toEqual([]);

    // 2. Offline while a manager changes a price elsewhere: the menu moved,
    //    so it (and only it among the stable families) is refetched.
    await context.setOffline(true);
    await page.waitForTimeout(2_000);
    await host.call('PATCH', `/api/v1/business/${host.business.id}/menu/items/${menu.paneer}`, {
      price: 290,
    });
    seen.length = 0;
    await context.setOffline(false);
    await expect
      .poll(() => seen.filter((p) => p.endsWith('/sync-state')).length, { timeout: 25_000 })
      .toBeGreaterThan(0);
    await expect(tile(page, 'Paneer tikka')).toContainText('290', { timeout: 15_000 });
    expect(seen.filter((p) => p.endsWith('/menu')).length).toBeGreaterThan(0);
    expect(
      seen.filter((p) => p.endsWith('/kitchen-stations') || p.endsWith('/floor-areas')),
    ).toEqual([]);
  } finally {
    await context.close();
  }
});
