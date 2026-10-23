import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext } from '@playwright/test';
import { END_CUSTOMER_NOTICE_VERSION } from '@ocopus/domain/browser';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import { completeOrder, db, placeOnlineOrder, testPhone } from './guest-hub-fixtures';
import { enableLoyalty } from './loyalty-fixtures';

/**
 * QA-6 P1-3: a Google-signed-in guest's order joins their account by id
 * (`orders.end_customer_id`) with sign-in at checkout off and no verified
 * phone: it shows in `/account/orders`, the hub's places, the rewards view
 * (as "not collecting points yet") and, once reviewed, the reviews list.
 * The number typed at checkout belongs to an existing walk-in record: the
 * order goes to that record as it would signed out, which is never linked to
 * the account, and its points never show there (CX4).
 *
 *   E2E_GUEST_ORIGIN          the guest host
 *   E2E_CUSTOMER_AUTH_SECRET  the API's CUSTOMER_AUTH_SECRET, to sign the
 *                             Google stand-in's session cookie (real OAuth
 *                             isn't run)
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const SECRET = process.env.E2E_CUSTOMER_AUTH_SECRET ?? '';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST || !SECRET, 'needs E2E_GUEST_ORIGIN and E2E_CUSTOMER_AUTH_SECRET');

let seed: StoreSeed;
const created: string[] = [];

/** A Google sign-in stand-in: verified email, no phone, notice accepted, a session cookie. */
async function googleGuest(ctx: BrowserContext, name: string, email: string): Promise<string> {
  const id = randomUUID();
  const token = randomBytes(24).toString('base64url');
  await db(async (c) => {
    await c.query(
      `insert into end_customers (id, name, email, email_verified, age_confirmed_at, notice_version, created_at, updated_at)
       values ($1, $2, $3, true, now(), $4, now(), now())`,
      [id, name, email, END_CUSTOMER_NOTICE_VERSION],
    );
    await c.query(
      `insert into end_customer_accounts (id, end_customer_id, provider_id, account_id, created_at, updated_at)
       values ($1, $2, 'google', $3, now(), now())`,
      [randomUUID(), id, `g-${Date.now()}`],
    );
    await c.query(
      `insert into end_customer_sessions (id, end_customer_id, token, expires_at, created_at, updated_at, user_agent)
       values ($1, $2, $3, now() + interval '7 days', now(), now(), 'qa6 google stand-in')`,
      [randomUUID(), id, token],
    );
  });
  created.push(id);
  const sig = createHmac('sha256', SECRET).update(token).digest('base64');
  await ctx.addCookies([
    {
      name: 'customer.session_token',
      value: encodeURIComponent(`${token}.${sig}`),
      domain: new URL(GUEST).hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  return id;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test.beforeAll(async () => {
  seed = await storeOwner(`qa6-id-${Date.now()}`, 'Spice Route');
  await enableLoyalty(seed.host);
});

test.afterAll(async () => {
  await db(async (c) => {
    for (const id of created) {
      await c.query('delete from end_customer_sessions where end_customer_id = $1', [id]);
      await c.query('delete from end_customer_accounts where end_customer_id = $1', [id]);
    }
  });
});

test('a Google guest’s order joins the account; the typed phone claims nothing', async ({
  browser,
}) => {
  const typed = testPhone();

  // A walk-in already holds the number (an earlier signed-out order).
  const anonCtx = await browser.newContext();
  const walkIn = await placeOnlineOrder(anonCtx.request, GUEST, seed, {
    name: 'Walk In',
    phone: typed,
  });
  await anonCtx.close();
  await completeOrder(walkIn.orderId);
  await pause(6500);

  const ctx = await browser.newContext({ viewport: { width: 390, height: 860 }, locale: 'en-IN' });
  const accountId = await googleGuest(ctx, 'Gauri Google', `gauri.${Date.now()}@example.test`);
  const page = await ctx.newPage();
  await routeFood(page);

  const placed = await placeOnlineOrder(page.request, GUEST, seed, { name: 'Gauri', phone: typed });

  // Stored for the account; the walk-in's record gets it, never linked.
  const rows = await db((c) =>
    c.query<{ id: string; end_customer_id: string | null; customer_id: string | null }>(
      'select id, end_customer_id, customer_id from orders where id = any($1)',
      [[placed.orderId, walkIn.orderId]],
    ),
  );
  const mine = rows.rows.find((r) => r.id === placed.orderId)!;
  const theirs = rows.rows.find((r) => r.id === walkIn.orderId)!;
  expect(mine.end_customer_id).toBe(accountId);
  expect(theirs.end_customer_id).toBeNull();
  expect(mine.customer_id).toBe(theirs.customer_id);
  const link = await db((c) =>
    c.query<{ end_customer_id: string | null }>(
      'select end_customer_id from customers where id = $1',
      [mine.customer_id],
    ),
  );
  expect(link.rows[0]?.end_customer_id ?? null).toBeNull();

  const get = async (path: string) => {
    const res = await page.request.get(`${GUEST}/api/v1/customer-auth/me/${path}`, {
      headers: { origin: GUEST },
    });
    expect(res.status(), path).toBe(200);
    return (await res.json()) as Record<string, unknown>;
  };

  // Orders: this one (with its tracker), never the walk-in's.
  const orders = (await get('orders')).orders as Array<{
    id: string;
    trackingToken: string | null;
  }>;
  expect(orders.map((o) => o.id)).toEqual([placed.orderId]);
  expect(orders[0]?.trackingToken).toBe(placed.trackingToken);
  // The hub's places and the live pill.
  expect(((await get('places')).places as Array<{ slug: string }>).map((p) => p.slug)).toEqual([
    seed.slug,
  ]);
  const live = (await get('orders?live=1')).orders as Array<{ id: string }>;
  expect(live.map((o) => o.id)).toEqual([placed.orderId]);
  // Rewards: no claim on the walk-in's points; the place is "not collecting".
  const loyalty = await get('loyalty');
  expect(loyalty.loyalty).toEqual([]);
  expect((loyalty.notCollecting as Array<{ slug: string }>).map((p) => p.slug)).toEqual([
    seed.slug,
  ]);

  // Reviewed from the tracker: it is the account's review.
  await completeOrder(placed.orderId);
  const review = await page.request.post(
    `${GUEST}/api/v1/public/order/track/${placed.trackingToken}/review`,
    {
      headers: { origin: GUEST, 'content-type': 'application/json' },
      data: { rating: 5, text: 'Lovely chai', visibility: 'private' },
    },
  );
  expect(review.status(), await review.text()).toBeLessThan(300);
  const reviews = (await get('reviews')).reviews as Array<{ business: { slug: string } }>;
  expect(reviews.map((r) => r.business.slug)).toEqual([seed.slug]);

  // "Order again" works for an order on a record the account doesn't own.
  const again = await page.request.post(
    `${GUEST}/api/v1/customer-auth/me/orders/${placed.orderId}/reorder`,
    {
      headers: { origin: GUEST },
    },
  );
  expect(again.status(), await again.text()).toBeLessThan(300);

  // The pages.
  await page.goto(`${GUEST}/account/orders`);
  await expect(page.getByText('Spice Route').first()).toBeVisible();
  await page.goto(`${GUEST}/account/rewards`);
  await expect(page.getByTestId('rewards-not-collecting')).toBeVisible();
  await expect(page.getByTestId('reward-not-collecting-row')).toHaveAttribute(
    'data-slug',
    seed.slug,
  );
  await ctx.close();
});
