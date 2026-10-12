import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import pg from 'pg';
import { API_URL, passConsent, signIn } from '../e2e/support';
import { routeFood, tableAt } from '../e2e/store-fixtures';
import { qrSimpleStore, trackedOrderId, type QrSimpleSeed } from '../e2e/qr-simple-fixtures';

/**
 * Design-review screenshots of "call staff from the table QR" (restroiq-
 * gaps-brief §2, docs/frontend/design/screens/call-waiter): the guest's
 * sheet and status strip (with the bill line), and the staff card, floor
 * badges, table panel and till sheet; 375, 768 (touch) and 1440, light and
 * dark. Writes only into its own folder. Run it alone, by its path:
 *
 *   E2E_BASE_URL=http://localhost:5192 E2E_API_URL=http://localhost:3020 \
 *     E2E_DATABASE_URL=… pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts tests/screens/call-waiter.shots.ts
 */

const DIR = fileURLToPath(new URL('../../../../docs/frontend/design/screens/call-waiter/', import.meta.url));
const SIZES = [
  [375, 812],
  [768, 1024],
  [1440, 900],
] as const;
const THEMES = ['light', 'dark'] as const;

const touch = (width: number): BrowserContextOptions =>
  width < 1024 ? { isMobile: true, hasTouch: true } : {};

async function settle(page: Page) {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(600);
}

async function guestContext(
  browser: Browser,
  width: number,
  height: number,
  theme: 'light' | 'dark',
  storageState?: BrowserContextOptions['storageState'],
) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: 'reduce',
    ...touch(width),
    ...(storageState ? { storageState } : {}),
  });
  const page = await context.newPage();
  await routeFood(page);
  return page;
}

/** Backdate a call this run made (test data only), so the late tone shows. */
async function backdate(id: string, minutes: number) {
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  try {
    await db.query(
      `UPDATE service_requests SET created_at = (now() AT TIME ZONE 'utc') - ($2 || ' minutes')::interval WHERE id = $1`,
      [id, String(minutes)],
    );
  } finally {
    await db.end();
  }
}

async function guestCall(seed: QrSimpleSeed, i: number, type: string, device: string) {
  const t = tableAt(seed, i);
  const token = await tableToken(seed, i);
  const res = await fetch(`${API_URL}/api/v1/public/order/${seed.slug}/service-requests`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-device-id': device },
    body: JSON.stringify({ table: t.tableNumber, t: token, type }),
  });
  const body = (await res.json()) as { request: { id: string } };
  return body.request.id;
}

async function tableToken(seed: QrSimpleSeed, i: number): Promise<string | undefined> {
  const r = await seed.host.call<{ table?: { qrToken?: string }; qrToken?: string }>(
    'GET',
    `/api/v1/business/${seed.host.business.id}/tables/${tableAt(seed, i).id}`,
  );
  return (r.table ?? r).qrToken ?? undefined;
}

test('call-waiter screens', async ({ browser }) => {
  test.setTimeout(1_800_000);
  mkdirSync(DIR, { recursive: true });
  for (const f of readdirSync(DIR)) if (f.endsWith('.png')) rmSync(`${DIR}${f}`);

  const seed = await qrSimpleStore(`wc-shots-${Date.now()}`, 'Apla Kitchen');
  const t1 = tableAt(seed, 0);
  const t2 = tableAt(seed, 1);
  const token2 = await tableToken(seed, 1);
  const menu = (t: { tableNumber: string }, token?: string) =>
    `/order/${seed.slug}/${t.tableNumber}${token ? `?t=${encodeURIComponent(token)}` : ''}`;
  const token1 = await tableToken(seed, 0);
  // The seed puts both tables on one spot; spread them for the plan.
  for (const [i, x] of [
    [0, 200],
    [1, 480],
  ] as const) {
    await seed.host.call('PATCH', `/api/v1/business/${seed.host.business.id}/tables/${tableAt(seed, i).id}`, {
      position: { x, y: 220 },
    });
  }

  // G1: the sheet, on a table that hasn't called yet.
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) {
      const page = await guestContext(browser, width, height, theme);
      await page.goto(menu(t2, token2));
      await settle(page);
      await page.screenshot({ path: `${DIR}g0-header-${width}-${theme}.png` });
      await page.getByRole('button', { name: 'Call staff' }).click();
      await settle(page);
      await page.screenshot({ path: `${DIR}g1-sheet-${width}-${theme}.png` });
      await page.context().close();
    }
  }

  // A guest at T1 orders (so the bill line has an amount), staff accept it.
  const setup = await guestContext(browser, 390, 844, 'light');
  await setup.goto(menu(t1, token1));
  await settle(setup);
  await setup.getByRole('button', { name: 'Add Masala chai' }).first().click();
  await setup.getByRole('button', { name: 'Add Paneer tikka' }).first().click();
  await setup.goto(`/order/${seed.slug}/${t1.tableNumber}/checkout${token1 ? `?t=${encodeURIComponent(token1)}` : ''}`);
  await settle(setup);
  await setup.getByLabel('Name').fill('Meera');
  await setup.getByLabel('Mobile number').fill('9876500081');
  await setup.getByRole('button', { name: /Send order to the restaurant/ }).click();
  await setup.waitForURL(/\/order\/track\//);
  const tracking = decodeURIComponent(new URL(setup.url()).pathname.split('/').pop() ?? '');
  const orderId = await trackedOrderId(API_URL, tracking);
  await seed.staff.call('POST', `/api/v1/business/${seed.host.business.id}/orders/${orderId}/accept`, {});
  // Then calls the waiter and asks for the bill, from the same phone.
  await setup.goto(menu(t1, token1));
  await settle(setup);
  for (const choice of [/Bring the bill/, /Call waiter/]) {
    await setup.getByRole('button', { name: /Call staff/ }).click();
    await setup.getByRole('dialog', { name: 'Call staff' }).getByRole('button', { name: choice }).click();
    await setup.getByRole('dialog', { name: 'Call staff' }).waitFor({ state: 'hidden' });
  }
  const guestState = await setup.context().storageState();
  await setup.context().close();

  // T2 asked for water three minutes ago: the late tone.
  const water = await guestCall(seed, 1, 'water', 'shots-device-0000000001');
  await backdate(water, 3);

  // G2: the strip, waiting, with the bill line.
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) {
      const page = await guestContext(browser, width, height, theme, guestState);
      await page.goto(menu(t1, token1));
      await settle(page);
      await page.screenshot({ path: `${DIR}g2-strip-${width}-${theme}.png` });
      await page.getByRole('button', { name: /Call staff/ }).click();
      await settle(page);
      await page.screenshot({ path: `${DIR}g3-sheet-asked-${width}-${theme}.png` });
      await page.context().close();
    }
  }

  // Staff, as the owner (so the manager controls show).
  const staffContext = await browser.newContext({ reducedMotion: 'reduce', deviceScaleFactor: 2 });
  const staff = await staffContext.newPage();
  await signIn(staff, seed.host.email);
  await passConsent(staff);
  await staff.goto(`${seed.host.business.base}/orders`);
  await settle(staff);
  const dismiss = staff.getByRole('button', { name: /Dismiss (announcement|maintenance notice)/ });
  while (await dismiss.first().isVisible().catch(() => false)) {
    await dismiss.first().click();
    await staff.waitForTimeout(300);
  }
  const storage = await staffContext.storageState();
  await staffContext.close();

  const staffShots = async (
    name: string,
    path: string,
    act?: (page: Page, width: number) => Promise<void>,
  ) => {
    for (const [width, height] of SIZES) {
      for (const theme of THEMES) {
        const context = await browser.newContext({
          viewport: { width, height },
          deviceScaleFactor: 2,
          colorScheme: theme,
          reducedMotion: 'reduce',
          storageState: storage,
          ...touch(width),
        });
        const page = await context.newPage();
        await routeFood(page);
        await page.goto(`${seed.host.business.base}${path}`);
        await settle(page);
        await act?.(page, width);
        await settle(page);
        await page.screenshot({ path: `${DIR}${name}-${width}-${theme}.png` });
        await context.close();
      }
    }
  };

  // S1: the cards, anywhere in the app.
  await staffShots('s1-toast', '/orders', async (page) => {
    await page.locator('[data-service-call]').first().waitFor();
  });
  // S2: the floor's badges, then the table panel with the calls on top.
  await staffShots('s2-floor', '/tables/layout');
  await staffShots('s2-table-panel', '/tables/layout', async (page) => {
    // The table's tile or plan shape is named with its calls.
    await page
      .getByRole('button', { name: new RegExp(`\\b${t1.tableNumber}\\b.*Bring the bill`) })
      .first()
      .click();
    await page.getByRole('region', { name: /^Calls from / }).waitFor();
  });
  // S3: the till's calls sheet.
  await staffShots('s3-pos-sheet', '/pos', async (page) => {
    await page.getByRole('button', { name: /^Table calls/ }).click();
    await page.getByRole('dialog', { name: 'Table calls' }).waitFor();
  });

  // Someone takes T1's waiter call: the guest's strip moves on.
  const calls = await seed.staff.call<{ requests: { id: string; tableId: string; type: string }[] }>(
    'GET',
    `/api/v1/business/${seed.host.business.id}/service-requests`,
  );
  const waiter = calls.requests.find((c) => c.tableId === t1.id && c.type === 'waiter');
  if (waiter) {
    await seed.staff.call(
      'POST',
      `/api/v1/business/${seed.host.business.id}/service-requests/${waiter.id}/acknowledge`,
      {},
    );
  }
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) {
      const page = await guestContext(browser, width, height, theme, guestState);
      await page.goto(menu(t1, token1));
      await settle(page);
      await page.screenshot({ path: `${DIR}g4-strip-on-the-way-${width}-${theme}.png` });
      await page.context().close();
    }
  }
  await staffShots('s4-pos-sheet-taken', '/pos', async (page) => {
    await page.getByRole('button', { name: /^Table calls/ }).click();
    await page.getByRole('dialog', { name: 'Table calls' }).waitFor();
  });
});
