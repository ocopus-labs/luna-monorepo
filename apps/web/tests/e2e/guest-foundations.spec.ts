import { expect, test, type APIRequestContext } from '@playwright/test';
import { owner } from './catalog-fixtures';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';

/**
 * CX1 (consumer-pages-plan v2): the guest API foundations and the guest
 * host's new path words, against the real API. Same two-host setup as
 * `guest-domain.spec.ts`:
 *
 *   E2E_GUEST_ORIGIN   the guest host (PUBLIC_GUEST_ORIGIN)
 *   E2E_SINGLE_ORIGIN  a second server with the guest env unset
 *
 * - the guest host forwards the new public endpoints (home, browse menu,
 *   dish page, the delivery and waitlist tracker aliases) same-origin, and
 *   still refuses the legacy tracker paths;
 * - home and menu work with online ordering off (never a dead end);
 * - the customer app's words (`/account`, `/<slug>/menu`, `/w/<token>`) are
 *   no longer read as a business or a table; the pages they open ship in
 *   CX2/CX3, so they 404 for now, but from host routing, not as a store;
 * - `/<slug>` still opens ordering on both hosts;
 * - reserved business slugs and table numbers are refused by the API.
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const SINGLE = process.env.E2E_SINGLE_ORIGIN ?? '';
const API = process.env.E2E_API_URL ?? 'http://localhost:3000';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST || !SINGLE, 'needs E2E_GUEST_ORIGIN and E2E_SINGLE_ORIGIN');

let seed: StoreSeed;
const biz = () => `/api/v1/business/${seed.host.business.id}`;

test.beforeAll(async () => {
  seed = await storeOwner(`guest-cx1-${Date.now()}`, 'Apla Adda');
});

async function json<T>(
  request: APIRequestContext,
  url: string,
): Promise<{ status: number; body: T; type: string }> {
  const res = await request.get(url, { maxRedirects: 0 });
  const type = res.headers()['content-type'] ?? '';
  return {
    status: res.status(),
    body: (type.includes('json') ? await res.json() : await res.text()) as T,
    type,
  };
}

test('guest host forwards the business home, same-origin', async ({ request }) => {
  const { status, body } = await json<{
    business: { slug: string; name: string };
    home: { landing: string; actions: string[] };
    ordering: { enabled: boolean };
    reviews: { public: boolean };
    storefront: Record<string, unknown>;
  }>(request, `${GUEST}/api/v1/public/business/${seed.slug}/home`);
  expect(status).toBe(200);
  expect(body.business).toMatchObject({ slug: seed.slug, name: 'Apla Adda' });
  expect(body.ordering.enabled).toBe(true);
  expect(body.home.landing).toBe('order');
  expect(body.home.actions.slice(0, 2)).toEqual(['order', 'menu']);
  expect(body.reviews.public).toBe(false);
  // The business phone is hidden by default: never in the payload.
  expect(JSON.stringify(body)).not.toContain('+919800000000');
});

test('guest host forwards the browse menu and the dish page', async ({ request }) => {
  const menu = await json<{
    categories: { name: string; items: { id: string; name: string; isAvailable: boolean }[] }[];
  }>(request, `${GUEST}/api/v1/public/business/${seed.slug}/menu`);
  expect(menu.status).toBe(200);
  const names = menu.body.categories.flatMap((c) => c.items.map((i) => i.name));
  expect(names).toContain('Masala chai');
  // Sold out stays on the menu, flagged.
  const noodles = menu.body.categories
    .flatMap((c) => c.items)
    .find((i) => i.name === 'Hakka noodles');
  expect(noodles?.isAvailable).toBe(false);

  const item = await json<{
    item: { id: string; name: string; price: number };
    category: { name: string };
  }>(request, `${GUEST}/api/v1/public/business/${seed.slug}/item/${seed.items.chai}`);
  expect(item.status).toBe(200);
  expect(item.body.item).toMatchObject({ id: seed.items.chai, name: 'Masala chai', price: 60 });
  expect(item.body.category.name).toBe('Coffee');

  const missing = await json<{ code: string }>(
    request,
    `${GUEST}/api/v1/public/business/${seed.slug}/item/nope`,
  );
  expect(missing.status).toBe(404);
  expect(missing.body.code).toBe('MENU_ITEM_NOT_FOUND');
});

test('guest host forwards the tracker aliases (API 404s), and still refuses the legacy paths', async ({
  request,
}) => {
  const waitlist = await json<{ code?: string }>(
    request,
    `${GUEST}/api/v1/public/waitlist/not-a-real-token`,
  );
  expect(waitlist.status).toBe(404);
  expect(waitlist.type).toContain('json');
  expect(waitlist.body.code).toBe('WAITLIST_ENTRY_NOT_FOUND');
  const delivery = await json<unknown>(
    request,
    `${GUEST}/api/v1/public/delivery/track/not-a-real-token`,
  );
  expect(delivery.status).toBe(404);
  expect(delivery.type).toContain('json');
  for (const legacy of ['/api/v1/waitlist/track/x', '/api/v1/delivery/track/x']) {
    const res = await json<string>(request, `${GUEST}${legacy}`);
    expect(res.status, legacy).toBe(404);
    expect(res.type, legacy).toContain('text/plain');
  }
});

test('guest host: /<slug> still opens ordering', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await routeFood(page);
  await page.goto(`${GUEST}/${seed.slug}`);
  await expect(page).toHaveURL(`${GUEST}/${seed.slug}`);
  await expect(page.getByRole('button', { name: 'Add Masala chai' }).first()).toBeVisible();
  await context.close();
});

test('guest host: the customer app words are not a business or a table (rider and booking pages ship in CX7/CX12)', async ({
  request,
}) => {
  // CX3 ships the hub, the account and the waitlist tracker on the guest host.
  for (const path of ['/account', '/account/orders', '/hub', '/w/some-token']) {
    const res = await request.get(`${GUEST}${path}`, { maxRedirects: 0 });
    expect(res.status(), path).toBe(200);
    expect(res.headers()['content-type'], path).toContain('text/html');
  }
  for (const path of ['/r/some-token', '/b/some-token']) {
    const res = await request.get(`${GUEST}${path}`, { maxRedirects: 0 });
    // Host routing's own 404 (no route), never a store page for "account"
    // or the table page for a table called "menu".
    expect(res.status(), path).toBe(404);
    expect(res.headers()['content-type'], path).toContain('text/plain');
  }
  // The business pages shipped in CX2 (guest-business-pages.spec.ts).
  for (const path of [`/${seed.slug}/menu`, `/${seed.slug}/home`, `/${seed.slug}/i/${seed.items.chai}`]) {
    const res = await request.get(`${GUEST}${path}`, { maxRedirects: 0 });
    expect(res.status(), path).toBe(200);
    expect(res.headers()['content-type'], path).toContain('text/html');
  }
  // Each of those pages reads the business home; the guest reads allow 5
  // per 2 s per address and route, and every request here is one address.
  await new Promise((r) => setTimeout(r, 2100));
  // A real table still opens at its short path (its page needs the QR token
  // to order, but the route is the table page, not a 404).
  const table = await request.get(`${GUEST}/${seed.slug}/${seed.tables[0]!.tableNumber}`, {
    maxRedirects: 0,
  });
  expect(table.headers()['content-type']).toContain('text/html');
});

test('single origin: /order-online/<slug> unchanged; short words mean nothing there', async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await routeFood(page);
  await page.goto(`${SINGLE}/order-online/${seed.slug}`);
  await expect(page.getByRole('button', { name: 'Add Masala chai' }).first()).toBeVisible();
  const res = await page.request.get(`${SINGLE}/${seed.slug}/menu`, { maxRedirects: 0 });
  expect(res.status()).not.toBe(200);
  await context.close();
});

test('ordering off: home opens the home and the menu still browses; the online config is refused', async () => {
  await seed.host.call('PUT', `${biz()}/online-ordering/settings`, { enabled: false });
  try {
    const home = (await (
      await fetch(`${API}/api/v1/public/business/${seed.slug}/home`)
    ).json()) as {
      home: { landing: string; actions: string[] };
      ordering: { enabled: boolean };
    };
    expect(home.ordering.enabled).toBe(false);
    expect(home.home.landing).toBe('home');
    expect(home.home.actions).not.toContain('order');
    expect(home.home.actions).toContain('menu');
    const menu = await fetch(`${API}/api/v1/public/business/${seed.slug}/menu`);
    expect(menu.status).toBe(200);
    const config = await fetch(`${API}/api/v1/order-online/${seed.slug}/config`);
    expect(config.status).toBe(400);
  } finally {
    await seed.host.call('PUT', `${biz()}/online-ordering/settings`, { enabled: true });
  }
});

test('owner settings: landing and hidden actions reach the home', async () => {
  const current = await seed.host.call<{ version: number }>('GET', `${biz()}/storefront/settings`);
  await seed.host.call('PUT', `${biz()}/storefront/settings`, {
    expectedVersion: current.version,
    home: { landing: 'home', hidden: ['directions'] },
    reviews: { public: true, dishReviews: true },
  });
  const home = (await (await fetch(`${API}/api/v1/public/business/${seed.slug}/home`)).json()) as {
    home: { landing: string; actions: string[] };
    reviews: { public: boolean; dishRatings: boolean };
  };
  expect(home.home.landing).toBe('home');
  expect(home.home.actions).toEqual(['order', 'menu', 'reviews']);
  expect(home.reviews).toEqual({ public: true, dishRatings: true });
});

test('the API refuses a table numbered like a guest page, and never hands out a reserved slug', async () => {
  const res = await seed.host
    .call('POST', `${biz()}/tables`, {
      tableNumber: 'menu',
      displayName: 'Menu',
      capacity: 2,
      position: { x: 0, y: 0, section: 'Inside' },
    })
    .then(
      () => '',
      (e: unknown) => String(e),
    );
  expect(res).toContain('400');
  expect(res).toContain('TABLE_NUMBER_RESERVED');

  const named = await owner(`guest-cx1-slug-${Date.now()}`, 'Account');
  expect(named.business.slug).toMatch(/^account-\d+$/);
});
