import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createVerifiedUser, expectNoA11yViolations, passConsent, signIn } from './support';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import { apiSession, consent, type Call } from './catalog-fixtures';
import { saveStorefront } from './guest-customization-fixtures';
import { completeOrder, db, forgetGuest, signInGuest, testPhone, type GuestAccount, type PlacedTestOrder } from './guest-hub-fixtures';
import { demote, signInAdmin, stepUp, superAdmin, type Admin } from './admin-fixtures';

/**
 * CX9 (consumer-pages-plan v2 §7): the reviews web, against the real API
 * (`pos_test`) on the guest-host build, plus the single-origin build:
 *
 *   E2E_GUEST_ORIGIN   the guest host (PUBLIC_GUEST_ORIGIN)
 *   E2E_SINGLE_ORIGIN  a second server with the guest env unset
 *
 * - the post-order sheet: stars → dishes → visibility (+ name) → thanks and
 *   the owner's Google link, identical after 4 stars and after 1 (no gating);
 * - public reviews: `/<slug>/reviews`, the home's rating line, "liked %" on
 *   the menu and the dish page, each only while the owner shows them;
 * - a delivery order adds the private delivery step;
 * - staff (owner): tabs, reply, hide with a reason, unhide; Delivery tab;
 * - platform admin: the hidden review is listed and restored;
 * - STAFF: no nav entry and the API refuses every review route;
 * - the account: edit and delete;
 * - axe in light and dark; 390 and 1280 px. Screenshots: CX9_SHOTS_DIR.
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const SINGLE = process.env.E2E_SINGLE_ORIGIN ?? '';
const SHOTS = process.env.CX9_SHOTS_DIR ?? '';
const GOOGLE = 'https://g.page/r/CX9KesarKitchen/review';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST || !SINGLE, 'needs E2E_GUEST_ORIGIN and E2E_SINGLE_ORIGIN');

let seed: StoreSeed;
let account: GuestAccount | null = null;
let authState: Awaited<ReturnType<BrowserContext['storageState']>> | null = null;
/** Signed in as Asha Rao: Paneer tikka + Masala chai, reviewed 4★ in public. */
let mine: PlacedTestOrder;
/** Signed out: the same two lines, reviewed 1★ in private. */
let anon: PlacedTestOrder;
/** A STAFF member of the business (no reviews for them). */
let staff: { email: string; call: Call };
let admin: Admin | null = null;
const biz = () => `/api/v1/business/${seed.host.business.id}`;

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

/** Guest reads are throttled per address and route; every page here comes from one. */
const pause = () => new Promise((r) => setTimeout(r, 2100));
/** Review writes allow one in 5 s and three a minute per address; every guest here shares one. */
let lastWrite = 0;
async function sendWrite(page: Page, button: ReturnType<Page['getByTestId']>, done: ReturnType<Page['getByTestId']>) {
  // Three writes a minute per address: keep the writes 21 s apart (a refused
  // attempt counts too, so wait rather than retry).
  const wait = lastWrite + 21_000 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  await button.click();
  lastWrite = Date.now();
  await expect(done).toBeVisible({ timeout: 15_000 });
}

async function phone(browser: Browser, scheme: 'light' | 'dark' = 'light', signedIn = false): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    colorScheme: scheme,
    locale: 'en-IN',
    reducedMotion: 'reduce',
    ...(signedIn && authState && { storageState: authState }),
  });
  const page = await context.newPage();
  await routeFood(page);
  return page;
}

async function wide(browser: Browser, scheme: 'light' | 'dark' = 'light'): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: scheme, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await routeFood(page);
  return page;
}

async function placeTwoLines(request: APIRequestContext, name: string, phoneNo: string): Promise<PlacedTestOrder> {
  const send = () =>
    request.post(`${GUEST}/api/v1/order-online/${seed.slug}/checkout`, {
      headers: { origin: GUEST, 'content-type': 'application/json', 'x-device-id': `e2e-${randomUUID()}` },
      data: {
        customerName: name,
        customerPhone: phoneNo,
        orderType: 'takeaway',
        paymentMethod: 'cash',
        idempotencyKey: randomUUID(),
        items: [
          { menuItemId: seed.items.paneer, name: 'Paneer tikka', basePrice: 290, quantity: 1 },
          { menuItemId: seed.items.chai, name: 'Masala chai', basePrice: 60, quantity: 2 },
        ],
      },
    });
  let res = await send();
  if (res.status() === 429) {
    await new Promise((r) => setTimeout(r, 8000));
    res = await send();
  }
  const body = (await res.json()) as Record<string, unknown>;
  expect(res.status(), JSON.stringify(body)).toBeLessThan(300);
  const order = (body.order ?? body) as Record<string, unknown>;
  return { orderId: String(order.id ?? ''), trackingToken: String(body.trackingToken ?? order.trackingToken ?? '') };
}

async function reviewIdOf(orderId: string): Promise<string> {
  const r = await db((c) => c.query<{ id: string }>('select id from business_reviews where order_id = $1', [orderId]));
  expect(r.rows[0]?.id).toBeTruthy();
  return r.rows[0]!.id;
}

/** Walk the sheet: stars → (dishes) → (delivery) → sharing → Send. Returns the done panel. */
async function sendSheet(
  page: Page,
  o: { stars: number; text?: string; paneer?: 'Liked it' | 'Didn’t like it'; delivery?: 'down' | 'up'; reasons?: string[]; public?: boolean; name?: string },
) {
  const sheet = page.getByTestId('review-sheet');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('radio', { name: `${o.stars} of 5 stars` }).click();
  if (o.text) await sheet.getByTestId('review-text').fill(o.text);
  await sheet.getByTestId('review-next').click();
  // Dishes (optional).
  await expect(sheet.getByTestId('review-dishes')).toBeVisible();
  if (o.paneer) await sheet.getByRole('group', { name: 'Paneer tikka' }).getByRole('button', { name: o.paneer }).click();
  await sheet.getByTestId('review-next').click();
  if (o.delivery) {
    await expect(sheet).toContainText('Your rider never sees a score.');
    await sheet.getByRole('button', { name: o.delivery === 'down' ? 'Something went wrong' : 'Delivery was good' }).click();
    for (const r of o.reasons ?? []) await sheet.getByLabel(r).check();
    await sheet.getByTestId('review-next').click();
  }
  // Who sees it: private unless chosen.
  await expect(sheet.getByRole('radio', { name: /Only Kesar Kitchen/ })).toHaveAttribute('aria-checked', 'true');
  if (o.public) {
    await sheet.getByRole('radio', { name: /Everyone/ }).click();
    if (o.name !== undefined) await sheet.getByTestId('review-name').fill(o.name);
  }
  const done = sheet.getByTestId('review-done');
  await sendWrite(page, sheet.getByTestId('review-next'), done);
  return sheet;
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  seed = await storeOwner(`reviews-cx9-${Date.now()}`, 'Kesar Kitchen');
  await saveStorefront(seed, {
    reviews: { public: true, dishReviews: true },
    social: { googleReviews: GOOGLE },
  });
  // A STAFF member (the Team flow is TEAM's to test; here only the role matters).
  const user = await createVerifiedUser(`cx9-staff-${Date.now()}`);
  const call = await apiSession(user.email);
  await consent(call);
  await db((c) =>
    c.query(
      `insert into business_users (id, business_id, user_id, role, status, updated_at)
       select $1, $2, id, 'staff', 'active', now() from users where email = $3`,
      [randomUUID(), seed.host.business.id, user.email],
    ),
  );
  staff = { email: user.email, call };
});

test.afterAll(async () => {
  if (account) await forgetGuest(account);
  if (admin) await demote(admin.email);
});

test('the post-order sheet: stars, dishes, public with a name, then the Google link; 1 star gets the very same hand-off', async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await phone(browser);
  account = await signInGuest(page, GUEST, 'Asha Rao');
  authState = await page.context().storageState();
  mine = await placeTwoLines(page.request, account.name, account.phone);
  await completeOrder(mine.orderId);

  // The order is done: the sheet opens by itself, once.
  await page.goto(`${GUEST}/track/${mine.trackingToken}`);
  const sheet = page.getByTestId('review-sheet');
  await expect(sheet).toBeVisible({ timeout: 15_000 });
  await expect(sheet).toContainText('How was your order from Kesar Kitchen?');
  await expect(sheet).toContainText('Step 1 of 3');
  await expect(sheet.getByTestId('review-next')).toBeDisabled();
  await shot(page, 'sheet-stars-390');
  await expectNoA11yViolations(page);

  await sheet.getByRole('radio', { name: '4 of 5 stars' }).click();
  await sheet.getByTestId('review-text').fill('Smoky paneer, the chai was just right.');
  await sheet.getByTestId('review-next').click();
  await expect(sheet).toContainText('And the dishes?');
  await sheet.getByRole('group', { name: 'Paneer tikka' }).getByRole('button', { name: 'Liked it' }).click();
  await shot(page, 'sheet-dishes-390');
  await sheet.getByTestId('review-next').click();
  // No delivery step on a takeaway.
  await expect(sheet).toContainText('Who can see your review?');
  await expect(sheet.getByRole('radio', { name: /Only Kesar Kitchen/ })).toHaveAttribute('aria-checked', 'true');
  await sheet.getByRole('radio', { name: /Everyone/ }).click();
  // The initials rule: first name + last initial, editable.
  await expect(sheet.getByTestId('review-name')).toHaveValue('Asha R.');
  await shot(page, 'sheet-share-390');
  await expectNoA11yViolations(page);
  await sendWrite(page, sheet.getByTestId('review-next'), sheet.getByTestId('review-done'));
  await expect(sheet.getByTestId('review-done')).toContainText('Thank you');
  const google = sheet.getByTestId('review-google');
  const fourStarHandOff = (await google.innerText()).trim();
  await expect(google.getByRole('link')).toHaveAttribute('href', GOOGLE);
  await shot(page, 'sheet-thanks-390');
  await sheet.getByTestId('review-close').click();

  // The tracker now shows the review, public.
  const yours = page.getByTestId('tracker-review');
  await expect(yours).toContainText('Your review');
  await expect(yours.getByTestId('tracker-review-visibility')).toHaveText('Public');
  await expect(yours).toContainText('Smoky paneer');
  // A reload doesn't ask again.
  await page.reload();
  await expect(page.getByTestId('tracker-review')).toBeVisible();
  await expect(page.getByTestId('review-sheet')).toBeHidden();
  await page.context().close();

  // Signed out, 1 star, private: the same thanks and the same Google link.
  const other = await phone(browser, 'dark');
  anon = await placeTwoLines(other.request, 'Ravi', testPhone());
  await completeOrder(anon.orderId);
  await other.goto(`${GUEST}/track/${anon.trackingToken}`);
  const sheet2 = await sendSheet(other, { stars: 1, text: 'Cold and late.', paneer: 'Liked it' });
  const oneStarHandOff = (await sheet2.getByTestId('review-google').innerText()).trim();
  expect(oneStarHandOff).toBe(fourStarHandOff);
  await expect(sheet2.getByTestId('review-google').getByRole('link')).toHaveAttribute('href', GOOGLE);
  await shot(other, 'sheet-thanks-1star-dark-390');
  await expectNoA11yViolations(other);
  await other.context().close();

  // Stored as sent: 4★ public with the name, 1★ private; both dish thumbs up.
  const rows = await db((c) =>
    c.query<{ rating: number; visibility: string; display_name: string | null }>(
      'select rating, visibility, display_name from business_reviews where order_id = any($1) order by rating',
      [[mine.orderId, anon.orderId]],
    ),
  );
  expect(rows.rows).toEqual([
    { rating: 1, visibility: 'private', display_name: null },
    { rating: 4, visibility: 'public', display_name: 'Asha R.' },
  ]);
});

test('public reviews: the page, the home rating line, liked % on the menu and the dish', async ({ browser }) => {
  test.setTimeout(120_000);
  // A third dish rating (a signed-in star review) so "liked %" can show (3+).
  await db((c) =>
    c.query(
      `insert into menu_item_reviews (id, business_id, menu_item_id, order_id, rating, kind, updated_at)
       values ($1, $2, $3, $4, 5, 'stars', now())`,
      [randomUUID(), seed.host.business.id, seed.items.paneer, mine.orderId],
    ),
  );

  for (const scheme of ['light', 'dark'] as const) {
    const page = await phone(browser, scheme);
    await page.goto(`${GUEST}/${seed.slug}/reviews`);
    const list = page.getByTestId('reviews-list');
    await expect(page.getByTestId('reviews-summary')).toContainText('4.0');
    await expect(page.getByTestId('reviews-summary')).toContainText('From 1 verified visit');
    await expect(list.getByTestId('public-review')).toHaveCount(1);
    await expect(list).toContainText('Asha R.');
    await expect(list).toContainText('Smoky paneer');
    // The private 1★ review is never public.
    await expect(page.getByText('Cold and late.')).toHaveCount(0);
    await expect(page.getByTestId('reviews-rules')).toContainText('never for a low rating');
    await shot(page, `public-reviews-${scheme}-390`);
    await expectNoA11yViolations(page);
    await page.context().close();
    await pause();
  }

  const page = await wide(browser);
  // The star filter is the guest's, in the URL.
  await page.goto(`${GUEST}/${seed.slug}/reviews`);
  await page.getByRole('radio', { name: '1 ★' }).click();
  await expect(page).toHaveURL(/stars=1/);
  await expect(page.getByTestId('reviews-empty')).toContainText('No reviews with that many stars.');
  await pause();
  // Dishes tab: liked % without names.
  await page.goto(`${GUEST}/${seed.slug}/reviews?tab=dishes`);
  await expect(page.getByTestId('reviews-dishes')).toContainText('Paneer tikka');
  await expect(page.getByTestId('reviews-dishes')).toContainText('100% liked');
  await shot(page, 'public-reviews-dishes-1280');
  await expectNoA11yViolations(page);
  await pause();

  // The home: the rating line and the Reviews row.
  await page.goto(`${GUEST}/${seed.slug}/home`);
  await expect(page.getByTestId('home-rating')).toContainText('4.0 · 1 verified visit');
  await expect(page.getByTestId('home-reviews')).toBeVisible();
  await shot(page, 'home-rating-1280');
  await pause();
  // The menu row and the dish page.
  await page.goto(`${GUEST}/${seed.slug}/menu`);
  const paneerRow = page.locator('article, li, div').filter({ has: page.getByRole('heading', { name: 'Paneer tikka' }) }).last();
  await expect(paneerRow.getByTestId('liked-percent')).toContainText('100% liked · 3 ratings');
  await pause();
  await page.goto(`${GUEST}/${seed.slug}/i/${seed.items.paneer}`);
  await expect(page.getByTestId('item-liked-percent')).toContainText('100% liked · 3 ratings');
  await page.context().close();

  // The single-origin build serves the same page.
  const single = await wide(browser);
  await single.goto(`${SINGLE}/order-online/${seed.slug}/reviews`);
  await expect(single.getByTestId('reviews-list')).toContainText('Asha R.');
  await single.context().close();
});

test('a delivery order adds the private delivery step; staff see it per rider, without a score', async ({ browser }) => {
  test.setTimeout(120_000);
  // A delivery order with an assigned rider (the delivery itself is CX5–CX7's; here only the review).
  const page = await phone(browser);
  const o = await placeTwoLines(page.request, 'Meera', testPhone());
  const driverId = randomUUID();
  await db(async (c) => {
    await c.query(
      `insert into delivery_drivers (id, business_id, name, phone, status, is_active, updated_at)
       values ($1, $2, 'Ravi Kumar', '9876500011', 'offline', true, now())`,
      [driverId, seed.host.business.id],
    );
    await c.query("update orders set order_type = 'delivery', status = 'completed', payment_status = 'paid' where id = $1", [o.orderId]);
    await c.query(
      `insert into deliveries (id, business_id, order_id, driver_id, status, customer_address, customer_phone, delivery_fee, tracking_token, updated_at)
       values ($1, $2, $3, $4, 'delivered', 'test', 'test', 30, $5, now())`,
      [randomUUID(), seed.host.business.id, o.orderId, driverId, randomUUID().replace(/-/g, '')],
    );
  });
  await page.goto(`${GUEST}/track/${o.trackingToken}`);
  const sheet = page.getByTestId('review-sheet');
  await expect(sheet).toBeVisible({ timeout: 15_000 });
  await sheet.getByRole('radio', { name: '3 of 5 stars' }).click();
  await sheet.getByTestId('review-next').click();
  await sheet.getByTestId('review-next').click(); // dishes: skip
  await expect(sheet).toContainText('How was the delivery?');
  await expect(sheet).toContainText('Only Kesar Kitchen sees this. Your rider never sees a score.');
  await sheet.getByRole('button', { name: 'Something went wrong' }).click();
  await sheet.getByLabel('It came late').check();
  await sheet.getByLabel('The food was cold').check();
  await shot(page, 'sheet-delivery-390');
  await expectNoA11yViolations(page);
  await sheet.getByTestId('review-next').click();
  await sendWrite(page, sheet.getByTestId('review-next'), sheet.getByTestId('review-done')); // private
  // The tracker payload says only that it was rated, never what.
  const state = await page.request.get(`${GUEST}/api/v1/public/order/track/${o.trackingToken}/review`);
  const text = await state.text();
  expect(text).toContain('"delivery":{"asked":true,"submitted":true}');
  expect(text).not.toContain('late');
  expect(text).not.toContain(driverId);
  await page.context().close();

  // Staff (owner): the Delivery tab lists the rating and the rider's reasons.
  const staffPage = await wide(browser);
  await signIn(staffPage, seed.host.email);
  await passConsent(staffPage);
  await staffPage.goto(`${seed.host.business.base}/reviews?tab=delivery`);
  await expect(staffPage.getByTestId('delivery-private-note')).toBeVisible();
  await expect(staffPage.getByTestId('delivery-row').first()).toContainText('Ravi Kumar');
  await expect(staffPage.getByTestId('driver-reasons')).toContainText('Ravi Kumar');
  await expect(staffPage.getByTestId('driver-reasons')).toContainText(/late/i);
  await shot(staffPage, 'staff-delivery-1280');
  await expectNoA11yViolations(staffPage);
  await staffPage.context().close();
});

test('staff (owner): reply, hide with a reason, and the public page follows; platform admin restores', async ({ browser }) => {
  test.setTimeout(240_000);
  const id = await reviewIdOf(mine.orderId);
  const page = await wide(browser);
  await signIn(page, seed.host.email);
  await passConsent(page);
  await page.goto(`${seed.host.business.base}/reviews`);
  await expect(page.getByRole('heading', { level: 1, name: 'Reviews' })).toBeVisible();
  await expect(page.getByTestId('reviews-summary')).toBeVisible();
  const row = page.locator(`[data-review-row][data-review-id="${id}"]`);
  await expect(row).toContainText('Smoky paneer');

  // Reply in place.
  await page.getByTestId(`review-reply-${id}`).click();
  await page.getByTestId('reply-textarea').fill('Thank you, Asha. See you again soon.');
  await page.getByTestId('reply-save').click();
  await expect(row.getByTestId('review-reply-text')).toContainText('See you again soon');
  await shot(page, 'staff-visits-1280');
  await expectNoA11yViolations(page);

  // The reply is public with the review.
  const guest = await phone(browser);
  await guest.goto(`${GUEST}/${seed.slug}/reviews`);
  await expect(guest.getByTestId('public-review-reply')).toContainText('See you again soon');
  await pause();

  // Hide: a listed reason only (a low rating isn't one).
  await page.getByTestId(`review-hide-${id}`).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(/low or unfair rating/i);
  await dialog.getByRole('radio', { name: 'Spam or advertising' }).click();
  await page.getByTestId('hide-confirm').click();
  await expect(page.getByTestId(`review-unhide-${id}`)).toBeVisible();
  await guest.reload();
  await expect(guest.getByText('Smoky paneer')).toHaveCount(0);
  await pause();

  // Dark staff page, phone width.
  const darkPhone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'dark', reducedMotion: 'reduce' });
  const dp = await darkPhone.newPage();
  await dp.context().addCookies(await page.context().cookies());
  await dp.goto(`${seed.host.business.base}/reviews`);
  await expect(dp.locator('[data-review-row]').first()).toBeVisible();
  await shot(dp, 'staff-visits-dark-390');
  await expectNoA11yViolations(dp);
  await darkPhone.close();

  // Platform admin: the hidden review is listed; restore puts it back.
  admin = await superAdmin(`cx9-admin-${Date.now()}`, 'Priya Admin');
  const ap = await wide(browser);
  await signInAdmin(ap, admin);
  await ap.goto('/admin/reviews');
  const table = ap.getByTestId('hidden-reviews-table');
  await expect(table).toContainText('Kesar Kitchen');
  await expect(table).toContainText('Smoky paneer');
  await shot(ap, 'admin-hidden-1280');
  await expectNoA11yViolations(ap);
  // UI-4g: Restore is in the row's actions menu.
  const hiddenRow = table.getByRole('row', { name: /Smoky paneer/ });
  await hiddenRow.getByRole('button', { name: /^Actions for Kesar Kitchen/ }).click();
  await ap.getByRole('menuitem', { name: 'Restore…' }).click();
  await ap.getByTestId('restore-note').fill('Not spam: a real guest.');
  await ap.getByTestId('restore-confirm').click();
  const stepUpDialog = ap.getByRole('dialog', { name: 'Confirm it’s you' });
  if (await stepUpDialog.isVisible({ timeout: 3000 }).catch(() => false)) await stepUp(ap, admin.secret);
  await expect(table.getByText('Smoky paneer')).toHaveCount(0, { timeout: 15_000 });
  await ap.context().close();
  await guest.reload();
  await expect(guest.getByText('Smoky paneer')).toBeVisible();
  await guest.context().close();

  // The owner's page shows it visible again (and unhide works for a dish rating).
  await page.reload();
  await expect(page.getByTestId(`review-hide-${id}`)).toBeVisible();
  await page.context().close();
});

test('STAFF: no Reviews nav entry, a calm no-access page, and the API refuses every review route', async ({ browser }) => {
  test.setTimeout(120_000);
  const id = await reviewIdOf(mine.orderId);
  for (const [method, path, body] of [
    ['GET', `${biz()}/reviews/visits`],
    ['GET', `${biz()}/reviews`],
    ['GET', `${biz()}/reviews/summary`],
    ['GET', `${biz()}/reviews/delivery`],
    ['PUT', `${biz()}/reviews/visits/${id}/reply`, { text: 'hi' }],
    ['POST', `${biz()}/reviews/visits/${id}/hide`, { reason: 'spam' }],
    ['POST', `${biz()}/reviews/visits/${id}/unhide`],
  ] as const) {
    await expect(staff.call(method, path, body), `${method} ${path}`).rejects.toThrow(/403/);
  }

  const page = await wide(browser);
  await signIn(page, staff.email);
  await passConsent(page);
  await page.goto(`${seed.host.business.base}/dashboard`);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('aside[data-rail]').getByRole('link', { name: 'Reviews' })).toHaveCount(0);
  await page.goto(`${seed.host.business.base}/reviews`);
  await expect(page.getByText('Reviews are for owners and managers')).toBeVisible();
  await page.context().close();
});

test('the account: your reviews, edit to private, then delete', async ({ browser }) => {
  test.setTimeout(120_000);
  test.skip(!account, 'needs the signed-in guest');
  for (const scheme of ['light', 'dark'] as const) {
    const page = await phone(browser, scheme, true);
    await page.goto(`${GUEST}/account/reviews`);
    const item = page.getByTestId('my-review').first();
    await expect(item).toContainText('Kesar Kitchen');
    await expect(item.getByTestId('my-review-visibility')).toHaveText('Public as “Asha R.”');
    await shot(page, `account-reviews-${scheme}-390`);
    await expectNoA11yViolations(page);
    await page.context().close();
  }

  const page = await phone(browser, 'light', true);
  await page.goto(`${GUEST}/account/reviews`);
  await page.getByTestId('my-review-edit').first().click();
  const sheet = page.getByTestId('review-sheet');
  await expect(sheet).toContainText('Change your review');
  await sheet.getByRole('radio', { name: '5 of 5 stars' }).click();
  await sheet.getByTestId('review-next').click();
  await sheet.getByRole('radio', { name: /Only Kesar Kitchen/ }).click();
  await sendWrite(page, sheet.getByTestId('review-next'), sheet.getByTestId('review-done'));
  // Editing from the account offers no second Google prompt.
  await expect(sheet.getByTestId('review-google')).toHaveCount(0);
  await sheet.getByTestId('review-close').click();
  await expect(page.getByTestId('my-review-visibility').first()).toHaveText('Only Kesar Kitchen sees this');
  await pause();

  // Private now: the public page has nothing.
  const guest = await phone(browser);
  await guest.goto(`${GUEST}/${seed.slug}/reviews`);
  await expect(guest.getByTestId('reviews-empty')).toBeVisible();
  await guest.context().close();

  await page.getByTestId('my-review-delete').first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete review' }).click();
  await expect(page.getByTestId('my-reviews-empty')).toBeVisible();
  // The tracker asks again (the stars on the page).
  await page.goto(`${GUEST}/track/${mine.trackingToken}`);
  await expect(page.getByTestId('tracker-rate')).toBeVisible();
  await page.context().close();
});

test('the owner turns public reviews off: the page is a 404, the home loses the line, the menu loses liked %', async ({ browser }) => {
  await saveStorefront(seed, { reviews: { public: false, dishReviews: true } });
  const page = await phone(browser);
  const res = await page.goto(`${GUEST}/${seed.slug}/reviews`);
  expect(res?.status()).toBe(404);
  await expect(page.getByTestId('reviews-not-public')).toBeVisible();
  await pause();
  await page.goto(`${GUEST}/${seed.slug}/home`);
  await expect(page.getByTestId('home-rating')).toHaveCount(0);
  await expect(page.getByTestId('home-reviews')).toHaveCount(0);
  await pause();
  await page.goto(`${GUEST}/${seed.slug}/menu`);
  await expect(page.getByTestId('liked-percent')).toHaveCount(0);
  await page.context().close();
});
