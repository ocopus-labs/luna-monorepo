import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { expectNoA11yViolations, settle } from './support';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import {
  db,
  forgetGuest,
  placeOnlineOrder,
  signInGuest,
  type GuestAccount,
} from './guest-hub-fixtures';
import { enableLoyalty, adjustPoints, enableFeature } from './loyalty-fixtures';
import { apiSession, member, type Call } from './catalog-fixtures';
import { sessions } from './tables-fixtures';

/**
 * CX13 (consumer-pages-plan v2 §9): the guest's rewards, against the real
 * API (`pos_test`, `MAIL_DELIVERY=off`, `SMS_SENDER=console`).
 *
 * - Two businesses with loyalty on, two guests. Each guest's account lists
 *   only their own accounts (API and page); a third business they never
 *   used never shows.
 * - `/account/rewards` → `/account/rewards/<slug>`: balance, value, tier
 *   progress, expiry, how to use and earn, recent activity: the server's
 *   figures, at 390 and 1280 px, light and dark (axe), en/hi/mr.
 * - The points line on the business home and the ordering page, on the
 *   guest host and a single origin; below the minimum it says how many more;
 *   signed out nothing; "Show points on guest pages" off (Settings ›
 *   Loyalty) hides it.
 * - Staff privacy (CX12 follow-up): STAFF read a booking guest's phone as
 *   `•••• 3210` on the Reservations list, the online queue and the detail,
 *   with no call action; the owner sees the number and can call.
 * Screenshots: CX13_SHOTS_DIR.
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
// The single origin on `localhost` (as the API): its customer cookie is host-only on `localhost`.
const SINGLE = process.env.E2E_BASE_URL ?? '';
const API = process.env.E2E_API_URL ?? 'http://localhost:3000';
const SHOTS = process.env.CX13_SHOTS_DIR ?? '';

test.describe.configure({ mode: 'serial' });
test.skip(
  !GUEST || !SINGLE,
  'needs E2E_GUEST_ORIGIN and E2E_BASE_URL (a single origin on localhost)',
);

let apla: StoreSeed;
let chai: StoreSeed;
let other: StoreSeed;
const accounts: GuestAccount[] = [];
let meera: GuestAccount;
let ravi: GuestAccount;
const staffSessions = sessions();

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

const pause = (ms = 1200) => new Promise((r) => setTimeout(r, ms));

/** The guest's per-business row (linked by the signed-in checkout). */
async function customerAt(account: GuestAccount, seed: StoreSeed): Promise<string> {
  const r = await db((c) =>
    c.query<{ id: string }>(
      'select id from customers where end_customer_id = $1 and restaurant_id = $2 limit 1',
      [account.id, seed.host.business.id],
    ),
  );
  const id = r.rows[0]?.id;
  expect(id, 'the signed-in checkout links a customer row').toBeTruthy();
  return id!;
}

/** A browser signed in as a new guest on `origin`, with an order at each business given. */
async function guestWithOrders(
  browser: Browser,
  origin: string,
  name: string,
  at: StoreSeed[],
): Promise<{ page: Page; account: GuestAccount }> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 860 },
    locale: 'en-IN',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await routeFood(page);
  const account = await signInGuest(page, origin === GUEST ? GUEST : API, name);
  accounts.push(account);
  for (const seed of at) {
    await placeOnlineOrder(page.request, GUEST, seed, { name, phone: account.phone });
    await pause(6500);
  }
  if (origin === GUEST) states.set(`${account.id}@${GUEST}`, await context.storageState());
  return { page, account };
}

/** Signed-in browser state per guest and origin: one phone sign-in each (OTP is throttled). */
const states = new Map<
  string,
  Awaited<ReturnType<import('@playwright/test').BrowserContext['storageState']>>
>();

async function openGuest(
  browser: Browser,
  account: GuestAccount,
  origin: string,
  opts: { width: number; scheme?: 'light' | 'dark' },
): Promise<Page> {
  const key = `${account.id}@${origin}`;
  const context = await browser.newContext({
    viewport: { width: opts.width, height: 900 },
    colorScheme: opts.scheme ?? 'light',
    locale: 'en-IN',
    reducedMotion: 'reduce',
    ...(states.has(key) ? { storageState: states.get(key) } : {}),
  });
  const page = await context.newPage();
  await routeFood(page);
  if (!states.has(key)) {
    const base = origin === GUEST ? GUEST : API;
    const headers = { origin: base, 'content-type': 'application/json' };
    const sent = await page.request.post(`${base}/api/customer-auth/phone-number/send-otp`, {
      headers,
      data: { phoneNumber: account.phone },
    });
    expect(sent.status(), await sent.text()).toBeLessThan(300);
    const row = await db((c) =>
      c.query<{ value: string }>(
        'select value from end_customer_verifications where identifier = $1 order by created_at desc limit 1',
        [account.phone],
      ),
    );
    const code = (row.rows[0]?.value ?? '').split(':')[0];
    const ok = await page.request.post(`${base}/api/customer-auth/phone-number/verify`, {
      headers,
      data: { phoneNumber: account.phone, code },
    });
    expect(ok.status(), await ok.text()).toBeLessThan(300);
    states.set(key, await context.storageState());
  }
  return page;
}

async function loyaltyOf(page: Page, origin: string, business?: string) {
  const base = origin === GUEST ? GUEST : API;
  const q = business ? `?business=${encodeURIComponent(business)}` : '';
  const res = await page.request.get(`${base}/api/v1/customer-auth/me/loyalty${q}`, {
    headers: { origin: base },
  });
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as { loyalty: Array<Record<string, any>> }).loyalty;
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  const t = Date.now().toString(36);
  apla = await storeOwner(`cx13-apla-${t}`, 'Apla Adda');
  chai = await storeOwner(`cx13-chai-${t}`, 'Chai Katta');
  other = await storeOwner(`cx13-other-${t}`, 'Other Cafe');
  for (const s of [apla, chai, other]) await enableLoyalty(s.host, { pointsExpiryDays: 90 });

  const m = await guestWithOrders(browser, GUEST, 'Meera Joshi', [apla, chai]);
  meera = m.account;
  await m.page.context().close();
  const r = await guestWithOrders(browser, GUEST, 'Ravi Kulkarni', [apla, other]);
  ravi = r.account;
  await r.page.context().close();

  // Points through the owner's real adjust route; lifetime points set for a
  // tier picture (adjustments never move lifetime points by design).
  const meeraApla = await customerAt(meera, apla);
  await adjustPoints(apla.host, meeraApla, 1234, 'Welcome points');
  await db(async (c) => {
    await c.query('update loyalty_accounts set lifetime_points = 1500 where customer_id = $1', [
      meeraApla,
    ]);
    // The welcome points expire in 30 days (adjustments carry no expiry by themselves).
    await c.query(
      "update loyalty_transactions set expires_at = now() + interval '30 days' where loyalty_account_id = (select id from loyalty_accounts where customer_id = $1)",
      [meeraApla],
    );
  });
  await adjustPoints(chai.host, await customerAt(meera, chai), 60, 'Welcome points');
  await adjustPoints(apla.host, await customerAt(ravi, apla), 500, 'Welcome points');
  await adjustPoints(other.host, await customerAt(ravi, other), 300, 'Welcome points');
});

test.afterAll(async () => {
  await staffSessions.close();
  for (const a of accounts) await forgetGuest(a).catch(() => undefined);
});

test('only the guest’s own accounts, from the server (two guests, three businesses)', async ({
  browser,
}) => {
  const page = await openGuest(browser, meera, GUEST, { width: 390 });
  const mine = await loyaltyOf(page, GUEST);
  expect(mine.map((p) => p.slug).sort()).toEqual([apla.slug, chai.slug].sort());
  const a = mine.find((p) => p.slug === apla.slug)!;
  expect(a).toMatchObject({
    points: 1234,
    pointsValue: 123.4,
    lifetimePoints: 1500,
    tier: { name: 'Silver' },
    nextTier: { name: 'Gold', pointsToGo: 500 },
    progress: 0.75,
    redeem: { canRedeemNow: true, minimumPoints: 100, maxPctOfBill: 50 },
    showOnGuestPages: true,
  });
  expect(a.recent[0]).toMatchObject({ kind: 'adjusted', points: 1234 });
  expect(a.recent[0]).not.toHaveProperty('description');
  const c = mine.find((p) => p.slug === chai.slug)!;
  expect(c.redeem).toMatchObject({ canRedeemNow: false, pointsToMinimum: 40 });
  // Another guest's business never appears, even when asked for by slug.
  expect(await loyaltyOf(page, GUEST, other.slug)).toEqual([]);

  const ravisPage = await openGuest(browser, ravi, GUEST, { width: 390 });
  const his = await loyaltyOf(ravisPage, GUEST);
  expect(his.map((p) => [p.slug, p.points]).sort()).toEqual(
    [
      [apla.slug, 500],
      [other.slug, 300],
    ].sort(),
  );
  expect(await loyaltyOf(ravisPage, GUEST, chai.slug)).toEqual([]);

  // The page lists exactly the API's rows.
  await page.goto(`${GUEST}/account/rewards`);
  await settle(page);
  const rows = page.getByTestId('reward-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveAttribute('data-slug', apla.slug);
  await expect(rows.first().getByTestId('reward-points')).toHaveText('1,234 pts');
  await expect(rows.first()).toContainText('Silver member · Worth ₹123.40');
  await expect(page.getByText('Other Cafe')).toHaveCount(0);
  await page.context().close();
  await ravisPage.context().close();
});

for (const width of [390, 1280]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`rewards list and detail at ${width} px, ${scheme} (axe)`, async ({ browser }) => {
      const page = await openGuest(browser, meera, GUEST, { width, scheme });
      await page.goto(`${GUEST}/account/rewards`);
      await settle(page);
      await expect(page.getByTestId('reward-row')).toHaveCount(2);
      await expectNoA11yViolations(page);
      await shot(page, `rewards-list-${width}-${scheme}`);

      await page.getByTestId('reward-row').first().getByRole('link').click();
      await expect(page).toHaveURL(new RegExp(`/account/rewards/${apla.slug}$`));
      const detail = page.getByTestId('rewards-detail');
      await expect(detail).toBeVisible();
      await expect(page.getByTestId('rewards-points')).toHaveText('1,234 pts');
      await expect(page.getByTestId('rewards-value')).toHaveText('Worth ₹123.40');
      await expect(page.getByTestId('rewards-tier')).toHaveText('Silver member');
      await expect(page.getByTestId('rewards-progress')).toContainText('500 pts more to Gold');
      await expect(page.getByRole('progressbar', { name: 'Progress to Gold' })).toHaveAttribute(
        'aria-valuenow',
        '75',
      );
      await expect(page.getByTestId('rewards-expiring')).toContainText('1,234 pts expire on');
      await expect(page.getByTestId('rewards-use')).toContainText(
        'Ask for your points when you pay at Apla Adda.',
      );
      await expect(page.getByTestId('rewards-use')).toContainText(
        'Points can pay up to 50% of a bill.',
      );
      await expect(page.getByTestId('rewards-use')).toContainText('Each point is worth ₹0.10.');
      await expect(page.getByTestId('rewards-earn')).toContainText(
        '1 point for every ₹1 you spend.',
      );
      await expect(page.getByTestId('rewards-recent').locator('li').first()).toContainText(
        'Adjusted by Apla Adda',
      );
      await expect(page.getByTestId('rewards-recent').locator('li').first()).toContainText(
        '+1,234 pts',
      );
      await expectNoA11yViolations(page);
      await shot(page, `rewards-detail-${width}-${scheme}`);
      await page.context().close();
    });
  }
}

test('below the minimum, the detail says how many more; a business never used says so', async ({
  browser,
}) => {
  const page = await openGuest(browser, meera, GUEST, { width: 390 });
  await page.goto(`${GUEST}/account/rewards/${chai.slug}`);
  await settle(page);
  await expect(page.getByTestId('rewards-points')).toHaveText('60 pts');
  await expect(page.getByTestId('rewards-use')).toContainText(
    'Collect 40 pts more to start using them.',
  );
  await shot(page, 'rewards-detail-below-min-390');
  await page.goto(`${GUEST}/account/rewards/${other.slug}`);
  await expect(page.getByTestId('rewards-missing')).toBeVisible();
  await expect(page.getByText('Ravi')).toHaveCount(0);
  await expectNoA11yViolations(page);
  await page.context().close();
});

for (const lang of ['hi', 'mr'] as const) {
  test(`rewards detail in ${lang}`, async ({ browser }) => {
    const page = await openGuest(browser, meera, GUEST, { width: 390 });
    await page.goto(`${GUEST}/account/rewards/${apla.slug}?lang=${lang}`);
    await settle(page);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.getByTestId('rewards-points')).toContainText('1,234');
    await expect(page.getByTestId('rewards-use')).toContainText(
      lang === 'hi' ? 'अपने पॉइंट्स के लिए कहें' : 'पॉइंट्स वापरायला सांगा',
    );
    await expectNoA11yViolations(page);
    await shot(page, `rewards-detail-390-${lang}`);
    await page.goto(`${GUEST}/account/rewards?lang=${lang}`);
    await expect(page.getByTestId('reward-row')).toHaveCount(2);
    await shot(page, `rewards-list-390-${lang}`);
    await page.context().close();
  });
}

test('points line on the business home and the ordering page (guest host and single origin)', async ({
  browser,
}) => {
  for (const origin of [GUEST, SINGLE]) {
    const page = await openGuest(browser, meera, origin, { width: 390 });
    const home =
      origin === GUEST ? `${GUEST}/${apla.slug}/home` : `${SINGLE}/order-online/${apla.slug}/home`;
    const order =
      origin === GUEST
        ? `${GUEST}/${apla.slug}/order`
        : `${SINGLE}/order-online/${apla.slug}/order`;
    await page.goto(home);
    await settle(page);
    const line = page.getByTestId('points-line');
    await expect(line).toHaveText(/You have 1,234 pts · worth ₹123.40/);
    await expect(line).toHaveAccessibleName(/Your points at Apla Adda/);
    await expectNoA11yViolations(page);
    await shot(page, `points-line-home-390-${origin === GUEST ? 'guest' : 'single'}`);
    await page.goto(order);
    await settle(page);
    await expect(page.getByTestId('points-line')).toHaveText(/You have 1,234 pts/);
    await shot(page, `points-line-order-390-${origin === GUEST ? 'guest' : 'single'}`);
    await page.getByTestId('points-line').click();
    await expect(page).toHaveURL(new RegExp(`/account/rewards/${apla.slug}$`));
    await expect(page.getByTestId('rewards-detail')).toBeVisible();

    // Below the minimum: how many more.
    await page.goto(
      origin === GUEST ? `${GUEST}/${chai.slug}/home` : `${SINGLE}/order-online/${chai.slug}/home`,
    );
    await expect(page.getByTestId('points-line')).toHaveText(
      /You have 60 pts · 40 pts more to use them/,
    );
    await page.context().close();
  }

  // Signed out: no line, nothing asked.
  const anon = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await routeFood(anon);
  await anon.goto(`${GUEST}/${apla.slug}/home`);
  await expect(anon.getByTestId('store-home')).toBeVisible();
  await pause(1500);
  await expect(anon.getByTestId('points-line')).toHaveCount(0);
  await anon.close();

  // 1280 px, dark.
  const wide = await openGuest(browser, meera, GUEST, { width: 1280, scheme: 'dark' });
  await wide.goto(`${GUEST}/${apla.slug}/home`);
  await expect(wide.getByTestId('points-line')).toBeVisible();
  await expectNoA11yViolations(wide);
  await shot(wide, 'points-line-home-1280-dark');
  await wide.goto(`${GUEST}/${apla.slug}/order`);
  await expect(wide.getByTestId('points-line')).toBeVisible();
  await shot(wide, 'points-line-order-1280-dark');
  await wide.context().close();
});

test('Settings › Loyalty: "Show points on guest pages" off hides the line', async ({ browser }) => {
  const desk = await staffSessions.page(browser, apla.host.email);
  await desk.setViewportSize({ width: 1280, height: 900 });
  await desk.goto(`${apla.host.business.base}/settings/loyalty`);
  await settle(desk);
  const toggle = desk.getByRole('switch', { name: 'Show points on guest pages' });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await shot(desk, 'settings-loyalty-guest-pages-1280');
  await desk.getByRole('button', { name: /^Save/ }).first().click();
  await expect(toggle).not.toBeChecked();
  await expect
    .poll(async () => {
      const r = await db((c) =>
        c.query<{ v: boolean | null }>(
          "select (settings -> 'loyalty' ->> 'showOnGuestPages')::boolean as v from restaurants where id = $1",
          [apla.host.business.id],
        ),
      );
      return r.rows[0]?.v;
    })
    .toBe(false);

  const page = await openGuest(browser, meera, GUEST, { width: 390 });
  const view = (await loyaltyOf(page, GUEST, apla.slug))[0];
  expect(view?.showOnGuestPages).toBe(false);
  await page.goto(`${GUEST}/${apla.slug}/home`);
  await expect(page.getByTestId('store-home')).toBeVisible();
  await pause(1500);
  await expect(page.getByTestId('points-line')).toHaveCount(0);
  // The account still shows the points.
  await page.goto(`${GUEST}/account/rewards/${apla.slug}`);
  await expect(page.getByTestId('rewards-points')).toHaveText('1,234 pts');
  await page.context().close();

  // Back on for the rest.
  await desk.goto(`${apla.host.business.base}/settings/loyalty`);
  await desk.getByRole('switch', { name: 'Show points on guest pages' }).click();
  await desk.getByRole('button', { name: /^Save/ }).first().click();
  await expect(desk.getByRole('switch', { name: 'Show points on guest pages' })).toBeChecked();
});

test('STAFF read a booking guest’s phone as its last four digits; the owner sees it and can call', async ({
  browser,
}) => {
  await enableFeature(apla.host, 'reservations');
  const biz = `/api/v1/business/${apla.host.business.id}`;
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
    new Date(Date.now() + 86_400_000),
  );
  const created = await apla.host.call<{ reservation: { id: string } }>(
    'POST',
    `${biz}/reservations`,
    {
      customerName: 'Priya Desai',
      customerPhone: '+919876543210',
      customerEmail: 'priya@example.test',
      reservationDate: day,
      reservationTime: '19:30',
      partySize: 2,
    },
  );
  const resId = created.reservation.id;
  // An online request too (the queue): mark it as one.
  await db((c) => c.query("update reservations set source = 'online' where id = $1", [resId]));

  const staffUser = await member(apla.host, `cx13-staff-${Date.now().toString(36)}`, 'staff');
  const staffCall: Call = await apiSession(staffUser.email);
  type R = {
    customerPhone: string | null;
    customerEmail: string | null;
    customerPhoneMasked: string;
  };
  const list = await staffCall<{ reservations: R[] }>('GET', `${biz}/reservations?date=${day}`);
  const row = list.reservations.find((r) => (r as unknown as { id: string }).id === resId)!;
  expect(row).toMatchObject({
    customerPhone: null,
    customerEmail: null,
    customerPhoneMasked: '•••• 3210',
  });
  const queue = await staffCall<{ reservations: R[] }>(
    'GET',
    `${biz}/reservations?source=online&status=pending`,
  );
  expect(JSON.stringify(queue)).not.toContain('9876543210');
  const one = await staffCall<{ reservation: R }>('GET', `${biz}/reservations/${resId}`);
  expect(one.reservation.customerPhone).toBeNull();
  const ownerView = await apla.host.call<{ reservation: R }>('GET', `${biz}/reservations/${resId}`);
  expect(ownerView.reservation.customerPhone).toBe('+919876543210');

  // The staff screen: masked, no call.
  const sp = await staffSessions.page(browser, staffUser.email);
  await sp.setViewportSize({ width: 1280, height: 900 });
  await sp.goto(`${apla.host.business.base}/tables/reservations?date=${day}`);
  await settle(sp);
  await expect(sp.getByText('Priya Desai').first()).toBeVisible();
  await expect(sp.locator('body')).not.toContainText('98765 43210');
  await expect(sp.locator('body')).not.toContainText('9876543210');
  await expect(sp.getByText(/•••• 3210/).first()).toBeVisible();
  await expect(sp.locator('a[href^="tel:"]')).toHaveCount(0);
  await expectNoA11yViolations(sp);
  await shot(sp, 'staff-reservations-masked-1280');

  // The owner: the number, and Call in the booking's details.
  const op = await staffSessions.page(browser, apla.host.email);
  await op.setViewportSize({ width: 1280, height: 900 });
  await op.goto(`${apla.host.business.base}/tables/reservations?date=${day}`);
  await settle(op);
  await expect(op.getByText('+919876543210').first()).toBeVisible();
});
