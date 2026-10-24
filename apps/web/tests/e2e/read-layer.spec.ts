import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import pg from 'pg';
import { apiSession, member, owner, type Owner } from './catalog-fixtures';
import { seedPosMenu, type PosMenuSeed } from './pos-fixtures';
import { API_URL, BASE_URL, passConsent, settle, signIn } from './support';

// Client read layer part A (read-layer-brief READ-00, BE-READ-02, FND-FR-63),
// against the real local API:
// - a price edited from one browser context reaches a second open till
//   through `catalog:changed`, without a reload;
// - a STAFF member's menu read carries no cost or commission fields, even
//   when the stored menu still holds legacy cost (BE-READ-00).

test.describe.configure({ mode: 'serial' });

let host: Owner;
let menu: PosMenuSeed;
let staff: { email: string };

const COST = /"(foodCost|costPerUnit|ingredients|commissionType|commissionValue)"\s*:/;

/** Write legacy cost into one stored item, as menus from before inventory phase A carry. */
async function plantLegacyCost(businessId: string, itemId: string): Promise<void> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    const { rows } = await client.query<{ id: string; categories: { items: Record<string, unknown>[] } }>(
      'select id, categories from menu_items where business_id = $1 order by created_at asc limit 1',
      [businessId],
    );
    const row = rows[0];
    if (!row) throw new Error('no menu row');
    row.categories.items = row.categories.items.map((i) =>
      i.id === itemId
        ? {
            ...i,
            foodCost: 41.5,
            commissionType: 'percentage',
            commissionValue: 8,
            ingredients: [
              {
                inventoryItemId: 'legacy-1',
                inventoryItemName: 'Paneer',
                quantityUsed: 0.15,
                unit: 'kg',
                costPerUnit: 380,
              },
            ],
          }
        : i,
    );
    // A legacy JSON-only write (relational catalog, CAT-6): the catalog rows
    // no longer reflect the head (rows_revision cleared), so every read takes
    // this compat copy, as during a rolling deploy, until the next catalog
    // write heals the rows from it. The revision (and its price book) stays.
    await client.query('update menu_items set categories = $2, rows_revision = null where id = $1', [
      row.id,
      row.categories,
    ]);
  } finally {
    await client.end();
  }
}

async function signedInContext(context: BrowserContext, email: string): Promise<Page> {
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

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await owner('read-layer', 'QA Read Layer Cafe');
  menu = await seedPosMenu(host);
  staff = await member(host, 'read-layer-staff', 'staff');
});

test('a price edited in one browser updates a second open till without a reload', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const tillContext = await browser.newContext({ baseURL: BASE_URL });
  const editorContext = await browser.newContext({ baseURL: BASE_URL });
  try {
    const till = await signedInContext(tillContext, host.email);
    // The signal itself, as the till's socket receives it.
    const frames: string[] = [];
    till.on('websocket', (ws) =>
      ws.on('framereceived', (f) => {
        if (typeof f.payload === 'string' && f.payload.includes('catalog:changed')) {
          frames.push(f.payload);
        }
      }),
    );
    await openTill(till);
    await expect(tile(till, 'Paneer tikka')).toContainText('260');
    // A marker that a reload would wipe.
    await till.evaluate(() => {
      (window as unknown as { __noReload: boolean }).__noReload = true;
    });
    const menuReads: string[] = [];
    till.on('request', (r) => {
      if (/\/api\/v1\/business\/[^/]+\/menu$/.test(new URL(r.url()).pathname)) menuReads.push(r.url());
    });

    // The second browser (the catalog editor's session) changes the price.
    const editor = await signedInContext(editorContext, host.email);
    await editor.goto(`${host.business.base}/menu`);
    const status = await editor.evaluate(
      async ({ businessId, itemId }) => {
        const res = await fetch(`/api/v1/business/${businessId}/menu/items/${itemId}`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ price: 275 }),
        });
        return res.status;
      },
      { businessId: host.business.id, itemId: menu.paneer },
    );
    expect(status).toBe(200);

    // The till hears `catalog:changed` and refetches the menu: new price, same page.
    await expect(tile(till, 'Paneer tikka')).toContainText('275', { timeout: 10_000 });
    expect(menuReads.length).toBeGreaterThan(0);
    // It came over the business room: ids and numbers only, no price.
    expect(frames.length).toBeGreaterThan(0);
    expect(frames[0]).toContain(host.business.id);
    expect(frames[0]).toContain('"scopes":["items"]');
    expect(frames[0]).not.toContain('275');
    expect(
      await till.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload),
    ).toBe(true);
  } finally {
    await tillContext.close();
    await editorContext.close();
  }
});

test('a STAFF menu read carries no cost or commission fields (BE-READ-00)', async () => {
  await plantLegacyCost(host.business.id, menu.paneer);
  const asStaff = await apiSession(staff.email);
  const res = await fetch(`${API_URL}/api/v1/business/${host.business.id}/menu`, {
    headers: { origin: BASE_URL, cookie: await cookieOf(staff.email) },
  });
  expect(res.status).toBe(200);
  const text = await res.text();
  expect(text).toContain('Paneer tikka');
  expect(text).not.toMatch(COST);
  // The item list and the item read are cost-free too.
  const list = await asStaff<unknown>('GET', `/api/v1/business/${host.business.id}/menu/items`).catch(
    (e: unknown) => e,
  );
  if (!(list instanceof Error)) expect(JSON.stringify(list)).not.toMatch(COST);
  // The owner still gets commission rules (never legacy cost).
  const ownerMenu = await host.call<{ items: Record<string, unknown>[] }>(
    'GET',
    `/api/v1/business/${host.business.id}/menu`,
  );
  const paneer = ownerMenu.items.find((i) => i.id === menu.paneer)!;
  expect(paneer.commissionValue).toBe(8);
  expect(paneer).not.toHaveProperty('foodCost');
  expect(paneer).not.toHaveProperty('ingredients');
});

/** A fresh session cookie for a raw fetch (so the response text is checked as sent). */
async function cookieOf(email: string): Promise<string> {
  const res = await fetch(`${API_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({ email, password: 'qa-e2e-pass-2026' }),
  });
  if (!res.ok) throw new Error(`sign-in: ${res.status}`);
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}
