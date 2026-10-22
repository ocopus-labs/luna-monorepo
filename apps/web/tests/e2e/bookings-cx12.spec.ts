import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { expectNoA11yViolations, grantFeatures, settle } from './support';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import { db, forgetGuest, signInGuest, testPhone, type GuestAccount } from './guest-hub-fixtures';
import { sessions } from './tables-fixtures';
import { setFeature } from './catalog-fixtures';

/**
 * CX12 (consumer-pages-plan v2 §8): online table bookings on the web,
 * against the real API (`pos_test`, `MAIL_DELIVERY=off`, `SMS_SENDER=console`
 * so the test reads the phone code back from the database).
 *
 * - The journey on the guest host and on a single origin, at 390, 768 and
 *   1280 px: the business home's "Book a table" → party → day → time → a
 *   note → the phone code in place (the test OTP) → the request → the
 *   tracker (`/b/<token>`) → staff confirm it from the Reservations queue →
 *   the guest sees it confirmed → the account lists it → the guest cancels
 *   (with the cut-off said up front).
 * - Instant mode books on the spot; once seated, the tracker takes a review
 *   (CX8 rules), labelled as a table booking in the account and staff lists.
 * - Staff turn a request down with a reason, and the guest reads it.
 * - Closed days, "not taking bookings", Settings › Online bookings (save,
 *   link, QR), axe in light and dark. Screenshots: CX12_SHOTS_DIR.
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
// The single origin on `localhost` (as the API): its customer cookie is host-only on `localhost`.
const SINGLE = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const API = process.env.E2E_API_URL ?? 'http://localhost:3000';
const SHOTS = process.env.CX12_SHOTS_DIR ?? '';
const ZONE = 'Asia/Kolkata';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST, 'needs E2E_GUEST_ORIGIN (the guest-host build)');

let seed: StoreSeed;
const accounts: GuestAccount[] = [];
const staff = sessions();

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

/** Guest reads are throttled per device and route; a short gap between pages. */
const pause = (ms = 1500) => new Promise((r) => setTimeout(r, ms));

function dayKey(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}
function weekdayOf(key: string): string {
  return new Date(`${key}T12:00:00Z`)
    .toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })
    .toLowerCase();
}

const biz = () => `/api/v1/business/${seed.host.business.id}`;

async function bookingSettings(patch: Record<string, unknown>): Promise<void> {
  const current = await seed.host.call<{ version: number }>(
    'GET',
    `${biz()}/online-booking/settings`,
  );
  await seed.host.call('PUT', `${biz()}/online-booking/settings`, {
    ...patch,
    expectedVersion: current.version,
  });
}

/** A guest phone: signed in (Google stand-in) but no verified phone yet, so the page asks for the code. */
async function guestPhone(
  browser: Browser,
  origin: string,
  opts: { width: number; scheme?: 'light' | 'dark'; verified?: boolean; name?: string },
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: opts.width, height: 900 },
    colorScheme: opts.scheme ?? 'light',
    locale: 'en-IN',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await routeFood(page);
  // The guest host proxies customer auth; a single origin calls the API itself (PUBLIC_API_BASE).
  const account = await signInGuest(
    page,
    origin === GUEST ? GUEST : API,
    opts.name ?? 'Meera Joshi',
  );
  accounts.push(account);
  if (!opts.verified) {
    await db((c) =>
      c.query(
        'update end_customers set phone_number = null, phone_number_verified = false where id = $1',
        [account.id],
      ),
    );
  }
  return page;
}

/** The short path on the guest host, the app's route path on a single origin. */
const paths = (origin: string) =>
  origin === GUEST
    ? { home: `/${seed.slug}/home`, book: `/${seed.slug}/book`, tracker: (t: string) => `/b/${t}` }
    : {
        home: `/order-online/${seed.slug}/home`,
        book: `/order-online/${seed.slug}/book`,
        tracker: (t: string) => `/booking/${t}`,
      };

/** Enter the phone code in the sheet: the code is read back from `pos_test` (console SMS). */
async function verifyPhoneInPlace(page: Page): Promise<string> {
  const phone = testPhone();
  const sheet = page.getByRole('dialog', { name: 'Verify your phone' });
  await expect(sheet).toBeVisible();
  await sheet.getByLabel('Mobile number').fill(phone.slice(3));
  await sheet.getByRole('button', { name: 'Send code' }).click();
  await expect(sheet.getByText(/6-digit|code/i).first()).toBeVisible();
  let code = '';
  for (let i = 0; i < 20 && !/^\d{6}$/.test(code); i++) {
    const row = await db((c) =>
      c.query<{ value: string }>(
        'select value from end_customer_verifications where identifier = $1 order by created_at desc limit 1',
        [phone],
      ),
    );
    code = (row.rows[0]?.value ?? '').split(':')[0] ?? '';
    if (!/^\d{6}$/.test(code)) await pause(500);
  }
  expect(code).toMatch(/^\d{6}$/);
  await sheet.getByRole('textbox').first().click();
  await page.keyboard.type(code);
  await expect(sheet).toBeHidden({ timeout: 20_000 });
  return phone;
}

async function tokenOf(page: Page): Promise<string> {
  await page.waitForURL(/\/(b|booking)\/[^/?]+/, { timeout: 30_000 });
  return new URL(page.url()).pathname.split('/').pop() ?? '';
}

async function staffQueue(browser: Browser): Promise<Page> {
  const page = await staff.page(browser, seed.host.email);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${seed.host.business.base}/tables/reservations`);
  await settle(page);
  return page;
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  seed = await storeOwner(`cx12-${Date.now().toString(36)}`, 'Apla Adda');
  // Through Settings › Features (it fits the plan), so the API's feature cache follows.
  await setFeature(seed.host, 'reservations', true).catch(() =>
    grantFeatures(seed.host.business.id, ['reservations']),
  );
  const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  // Open 11:00–23:00 every day except the day after tomorrow (a closed day in the strip).
  const closed = weekdayOf(dayKey(2));
  const hours = Object.fromEntries(
    days.map((d) => [
      d,
      d === closed
        ? { open: '11:00', close: '23:00', isClosed: true }
        : { open: '11:00', close: '23:00', isClosed: false },
    ]),
  );
  await seed.host.call('PATCH', `${biz()}/settings`, { businessHours: hours });
  await bookingSettings({
    enabled: true,
    mode: 'request',
    slotMinutes: 30,
    durationMinutes: 90,
    leadMinutes: 0,
    maxDaysAhead: 14,
    lastSeatingMinutes: 60,
    maxBookingsPerSlot: 4,
    maxPerPhonePerDay: 3,
    cancelCutoffMinutes: 120,
    note: 'Tables are held for 15 minutes after the booked time.',
  });
});

test.afterAll(async () => {
  await staff.close();
  for (const a of accounts) await forgetGuest(a).catch(() => undefined);
});

const JOURNEYS = [
  { origin: () => GUEST, width: 390, label: 'guest-390' },
  { origin: () => GUEST, width: 768, label: 'guest-768' },
  { origin: () => SINGLE, width: 1280, label: 'single-1280' },
] as const;

for (const j of JOURNEYS) {
  test(`journey ${j.label}: home → book with the test OTP → staff confirm → account → cancel`, async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    const origin = j.origin();
    const p = paths(origin);
    const page = await guestPhone(browser, origin, { width: j.width });
    const tomorrow = dayKey(1);

    await page.goto(`${origin}${p.home}`);
    const book = page.getByTestId('home-book');
    await expect(book).toBeVisible();
    await book.click();
    await page.waitForURL(new RegExp(`${p.book.replace(/\//g, '\\/')}$`));
    await expect(page.getByTestId('booking-page')).toBeVisible();
    await expect(page.getByTestId('booking-mode')).toContainText('confirms it');
    await expect(page.getByTestId('booking-owner-note')).toContainText('held for 15 minutes');
    // The day after tomorrow is closed: shown, and not choosable.
    await expect(page.locator(`[data-date="${dayKey(2)}"]`)).toBeDisabled();
    await shot(page, `book-${j.label}-light`);
    await expectNoA11yViolations(page);

    await page.getByRole('button', { name: '4 people', exact: true }).click();
    await page.locator(`[data-date="${tomorrow}"]`).click();
    const slot = page.locator('[data-time="19:30"]');
    await expect(slot).toBeEnabled();
    await slot.click();
    await expect(slot).toHaveAttribute('aria-pressed', 'true');
    await page.getByLabel('Note (optional)').fill('A high chair, please');
    const send = page.getByTestId(j.width >= 1024 ? 'booking-send-wide' : 'booking-send');
    await expect(send).toHaveText('Verify phone to book');
    await shot(page, `book-${j.label}-chosen`);
    await send.click();
    await verifyPhoneInPlace(page);

    // Verified: the request goes on its own, then the tracker.
    const token = await tokenOf(page);
    expect(token.length).toBeGreaterThan(10);
    const tracker = page.getByTestId('booking-tracker');
    await expect(tracker).toHaveAttribute('data-status', 'pending');
    await expect(page.getByTestId('booking-status')).toHaveText('Request sent');
    await expect(page.getByTestId('booking-sent')).toBeVisible();
    await expect(page.getByTestId('booking-cancel-until')).toContainText(
      'You can cancel here until',
    );
    await expect(page.getByTestId('booking-ics')).toHaveAttribute('href', /\/booking\/.+\/ics$/);
    await shot(page, `tracker-${j.label}-requested`);
    await expectNoA11yViolations(page);

    // The .ics answers through this host.
    const ics = await page.request.get(
      await page
        .getByTestId('booking-ics')
        .getAttribute('href')
        .then((h) => new URL(h!, page.url()).href),
    );
    expect(ics.status()).toBe(200);
    expect(await ics.text()).toContain('BEGIN:VCALENDAR');

    // Staff confirm it from the online queue.
    const desk = await staffQueue(browser);
    const request = desk
      .getByTestId('online-request')
      .filter({ hasText: 'Meera Joshi' })
      .filter({ hasText: '19:30' });
    await expect(request.first()).toBeVisible({ timeout: 20_000 });
    await expect(request.first()).toContainText('A high chair, please');
    if (j.label === 'guest-390') {
      await shot(desk, 'staff-reservations-queue-1280');
      await expectNoA11yViolations(desk);
    }
    await request.first().getByRole('button', { name: 'Confirm' }).click();
    await expect(request).toHaveCount(0, { timeout: 20_000 });

    // The guest sees it confirmed.
    await pause();
    await page.reload();
    await expect(tracker).toHaveAttribute('data-status', 'confirmed');
    await expect(page.getByTestId('booking-status')).toHaveText('Confirmed');
    await shot(page, `tracker-${j.label}-confirmed`);

    // The account lists it under Upcoming.
    await page.goto(`${origin}/account/bookings`);
    const row = page.getByTestId('my-bookings-upcoming').getByTestId('my-booking').first();
    await expect(row).toContainText('Apla Adda');
    await expect(row).toContainText('7:30 pm');
    await expect(row).toContainText('Confirmed');
    await shot(page, `account-bookings-${j.label}`);
    await expectNoA11yViolations(page);

    // Cancel from the tracker.
    await row.click();
    await page.waitForURL(/\/(b|booking)\//);
    await page.getByTestId('booking-cancel-open').click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('Cancel this booking?');
    await dialog.getByRole('button', { name: 'Cancel booking' }).click();
    await expect(tracker).toHaveAttribute('data-status', 'cancelled');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('You cancelled this booking');
    await expect(page.getByTestId('booking-again')).toBeVisible();
    await page.context().close();
  });
}

test('instant mode books on the spot; once seated the tracker takes a review, labelled as a booking', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  await bookingSettings({ mode: 'instant' });
  try {
    const page = await guestPhone(browser, GUEST, {
      width: 390,
      verified: true,
      name: 'Kabir Rao',
    });
    await page.goto(`${GUEST}/${seed.slug}/book`);
    await expect(page.getByTestId('booking-mode')).toContainText('booked straight away');
    await page.getByRole('button', { name: '2 people', exact: true }).click();
    await page.locator(`[data-date="${dayKey(1)}"]`).click();
    await page.locator('[data-time="13:00"]').click();
    const send = page.getByTestId('booking-send');
    await expect(send).toHaveText('Book table');
    await send.click();
    const token = await tokenOf(page);
    await expect(page.getByTestId('booking-tracker')).toHaveAttribute('data-status', 'confirmed');
    await expect(page.getByTestId('booking-sent')).toContainText('Booked');

    // The party arrives (staff seat it): the tracker asks how it was.
    await db((c) =>
      c.query(
        "update reservations set status = 'seated', seated_at = now(), starts_at = now() - interval '30 minutes' where tracking_token = $1",
        [token],
      ),
    );
    await page.reload();
    await expect(page.getByTestId('booking-tracker')).toHaveAttribute('data-status', 'seated');
    const rate = page.getByTestId('booking-rate');
    await expect(rate).toBeVisible();
    await shot(page, 'tracker-guest-390-seated-review');
    await rate.getByRole('radio', { name: '4 of 5 stars' }).click();
    const sheet = page.getByTestId('review-sheet');
    await expect(sheet).toBeVisible();
    await sheet.getByRole('textbox').first().fill('Warm service, lovely window table.');
    await sheet.getByTestId('review-next').click();
    // Private by default (no gating): send as it is.
    await sheet.getByTestId('review-next').click();
    await expect(sheet.getByTestId('review-done')).toBeVisible({ timeout: 20_000 });
    await sheet.getByTestId('review-close').click();
    await expect(page.getByTestId('booking-review')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('booking-review')).toContainText('Warm service');

    // The account's reviews say it was a table booking.
    await page.goto(`${GUEST}/account/reviews`);
    await expect(page.getByTestId('my-review-booking').first()).toHaveText('Table booking');

    // Staff Reviews: the booking is named instead of an order.
    const desk = await staff.page(browser, seed.host.email);
    await desk.goto(`${seed.host.business.base}/reviews`);
    await settle(desk);
    await expect(desk.getByTestId('review-booking-ref').first()).toContainText('Table booking');
    await page.context().close();
  } finally {
    await bookingSettings({ mode: 'request' });
  }
});

test('staff turn a request down with a reason; the guest reads it', async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await guestPhone(browser, GUEST, { width: 390, verified: true, name: 'Tara Shah' });
  await page.goto(`${GUEST}/${seed.slug}/book`);
  await page.locator(`[data-date="${dayKey(1)}"]`).click();
  await page.locator('[data-time="21:00"]').click();
  await page.getByTestId('booking-send').click();
  await tokenOf(page);
  await expect(page.getByTestId('booking-tracker')).toHaveAttribute('data-status', 'pending');

  const desk = await staffQueue(browser);
  const request = desk.getByTestId('online-request').filter({ hasText: 'Tara Shah' });
  await expect(request).toBeVisible({ timeout: 20_000 });
  await request.getByRole('button', { name: 'Turn down' }).click();
  const dialog = desk.getByRole('alertdialog');
  await dialog.getByLabel('Reason (optional)').fill('Fully booked for a private event');
  await shot(desk, 'staff-reject-dialog-1280');
  await expectNoA11yViolations(desk);
  await dialog.getByRole('button', { name: 'Turn down' }).click();
  await expect(request).toHaveCount(0, { timeout: 20_000 });

  await pause();
  await page.reload();
  await expect(page.getByTestId('booking-tracker')).toHaveAttribute('data-status', 'cancelled');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Apla Adda couldn’t take this booking',
  );
  await expect(page.getByTestId('booking-detail')).toContainText(
    'Fully booked for a private event',
  );
  await shot(page, 'tracker-guest-390-turned-down');
  await page.context().close();
});

test('dark mode: booking page and tracker pass axe', async ({ browser }) => {
  test.setTimeout(180_000);
  for (const width of [390, 1280]) {
    const page = await guestPhone(browser, GUEST, {
      width,
      scheme: 'dark',
      verified: true,
      name: 'Ira Nair',
    });
    await page.goto(`${GUEST}/${seed.slug}/book`);
    await page.locator(`[data-date="${dayKey(1)}"]`).click();
    await page.locator('[data-time="12:00"]').click();
    await shot(page, `book-guest-${width}-dark`);
    await expectNoA11yViolations(page);
    await page.getByTestId(width >= 1024 ? 'booking-send-wide' : 'booking-send').click();
    await tokenOf(page);
    await expect(page.getByTestId('booking-tracker')).toBeVisible();
    await shot(page, `tracker-guest-${width}-dark`);
    await expectNoA11yViolations(page);
    await page.goto(`${GUEST}/account/bookings`);
    await expect(page.getByTestId('my-booking').first()).toBeVisible();
    await expectNoA11yViolations(page);
    await page.context().close();
    await pause();
  }
});

test('signed out: the page says so and Sign in keeps the choices; a wrong link is a calm not-found', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto(`${GUEST}/${seed.slug}/book`);
  await page.locator(`[data-date="${dayKey(1)}"]`).click();
  await page.locator('[data-time="20:00"]').click();
  await expect(page.getByTestId('booking-account-line')).toContainText('sign in');
  const send = page.getByTestId('booking-send');
  await expect(send).toHaveText('Sign in to book');
  await send.click();
  await expect(page.getByRole('dialog')).toContainText('Sign in to book at Apla Adda');
  const kept = await page.evaluate(
    (slug) => sessionStorage.getItem(`ocopus:booking-draft:${slug}`),
    seed.slug,
  );
  expect(kept).toContain('"time":"20:00"');

  await page.goto(`${GUEST}/b/not-a-real-booking-token`);
  await expect(page.getByTestId('booking-missing')).toBeVisible();
  await expectNoA11yViolations(page);
  await context.close();
});

test('settings › online bookings: load, save, link and QR; off → the page and the home say so', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const desk = await staff.page(browser, seed.host.email);
  for (const [width, scheme] of [
    [1280, 'light'],
    [390, 'dark'],
  ] as const) {
    await desk.setViewportSize({ width, height: 900 });
    await desk.emulateMedia({ colorScheme: scheme });
    await desk.goto(`${seed.host.business.base}/settings/online-bookings`);
    await settle(desk);
    await expect(desk.getByTestId('booking-url')).toContainText(`/${seed.slug}/book`);
    await expect(desk.getByTestId('booking-qr-download')).toBeVisible();
    await shot(desk, `settings-online-bookings-${width}-${scheme}`);
    await expectNoA11yViolations(desk);
  }
  await desk.emulateMedia({ colorScheme: 'light' });
  await desk.setViewportSize({ width: 1280, height: 900 });

  // Turn bookings off from the form and save.
  await desk.getByTestId('booking-enabled').click();
  await desk.getByRole('button', { name: 'Save' }).first().click();
  await expect(desk.getByTestId('booking-link-off')).toBeVisible({ timeout: 15_000 });

  const guest = await browser.newContext({
    viewport: { width: 390, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await guest.newPage();
  await page.goto(`${GUEST}/${seed.slug}/book`);
  await expect(page.getByTestId('booking-off')).toBeVisible();
  await shot(page, 'book-guest-390-off');
  await expectNoA11yViolations(page);
  await page.goto(`${GUEST}/${seed.slug}/home`);
  await expect(page.getByTestId('store-home')).toBeVisible();
  await expect(page.getByTestId('home-book')).toHaveCount(0);
  await guest.close();

  await bookingSettings({ enabled: true });
});

/**
 * The en-XA pseudo-locale (`I18N_PSEUDO=1` vite dev on a single origin,
 * E2E_PSEUDO_ORIGIN): every new page is translated (no plain English left)
 * and nothing is clipped or scrolls sideways at 390 and 1280 px.
 */
const PSEUDO = process.env.E2E_PSEUDO_ORIGIN ?? '';

async function pseudoCheck(page: Page, label: string): Promise<void> {
  await expect(page.locator('body')).toContainText('क्ष');
  const r = await page.evaluate(() => {
    const clipped: string[] = [];
    const english: string[] = [];
    for (const el of Array.from(
      document.querySelectorAll<HTMLElement>('main *, [data-testid="booking-bar"] *'),
    )) {
      if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue;
      const own = Array.from(el.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => (n.textContent ?? '').trim())
        .join(' ')
        .trim();
      if (own.length <= 1) continue;
      // The owner's own text is shown as written (translations are the owner's).
      if (el.closest('[data-testid="booking-owner-note"]')) continue;
      const style = getComputedStyle(el);
      if (el.clientWidth > 2 && el.clientHeight > 2 && !style.clipPath.includes('inset(50%)')) {
        const hides = ['hidden', 'clip'].includes(style.overflowX);
        if (hides && style.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 1)
          clipped.push(own.slice(0, 60));
      }
      // Plain English words (3+ ASCII letters) outside data: names, the slug, URLs, and dates
      // and times from Intl in the formatting locale (en for en-XA), not from messages.
      const rest = own
        .replace(/Apla Adda|Meera|Pseudo|https?:\S+/g, '')
        .replace(
          /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|IST|am|pm)\b/g,
          '',
        );
      if (/[a-z]{3,}/i.test(rest) && !/क्ष|[àéîöüƀçðƒĝĥĵķļɱñþǫŕ]/.test(own))
        english.push(own.slice(0, 60));
    }
    return {
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      clipped,
      english,
    };
  });
  expect(r.page, `${label}: page scrolls sideways`).toBeLessThanOrEqual(0);
  expect(r.clipped, `${label}: clipped text`).toEqual([]);
  expect(r.english, `${label}: untranslated text`).toEqual([]);
}

test('en-XA pseudo-locale: the new pages are translated and nothing is clipped', async ({
  browser,
}) => {
  test.skip(!PSEUDO, 'needs E2E_PSEUDO_ORIGIN (vite dev with I18N_PSEUDO=1)');
  test.setTimeout(300_000);
  for (const width of [390, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      reducedMotion: 'reduce',
      baseURL: PSEUDO,
    });
    const page = await context.newPage();
    const account = await signInGuest(page, PSEUDO, 'Meera Pseudo');
    accounts.push(account);
    await page.goto(`${PSEUDO}/order-online/${seed.slug}/book`);
    // vite dev hydrates slowly: click until the day is chosen.
    const day = page.locator(`[data-date="${dayKey(1)}"]`);
    await expect(async () => {
      await day.click();
      await expect(day).toHaveAttribute('aria-pressed', 'true', { timeout: 2000 });
    }).toPass({ timeout: 60_000 });
    await page.locator(width === 390 ? '[data-time="14:00"]' : '[data-time="14:30"]').click();
    await pseudoCheck(page, `book ${width}`);
    await shot(page, `book-${width}-en-XA`);
    await page.getByTestId(width >= 1024 ? 'booking-send-wide' : 'booking-send').click();
    await tokenOf(page);
    await expect(page.getByTestId('booking-tracker')).toBeVisible();
    await pseudoCheck(page, `tracker ${width}`);
    await shot(page, `tracker-${width}-en-XA`);
    await page.goto(`${PSEUDO}/account/bookings`);
    await expect(page.getByTestId('my-booking').first()).toBeVisible();
    await pseudoCheck(page, `account ${width}`);
    await shot(page, `account-bookings-${width}-en-XA`);
    await context.close();

    const desk = await browser.newContext({
      viewport: { width, height: 900 },
      reducedMotion: 'reduce',
      baseURL: PSEUDO,
    });
    // The staff session from the regular build (cookies are per host, both on `localhost`):
    // the pseudo sign-in form's own labels are pseudo text.
    const signedIn = await staff.page(browser, seed.host.email);
    await desk.addCookies(await signedIn.context().cookies());
    const sp = await desk.newPage();
    await sp.goto(`${seed.host.business.base}/settings/online-bookings`);
    await expect(sp.getByTestId('booking-url')).toBeVisible({ timeout: 30_000 });
    await pseudoCheck(sp, `settings ${width}`);
    await shot(sp, `settings-online-bookings-${width}-en-XA`);
    await sp.goto(`${seed.host.business.base}/tables/reservations`);
    await expect(sp.getByTestId('online-requests')).toBeVisible({ timeout: 30_000 });
    await pseudoCheck(sp, `reservations ${width}`);
    await shot(sp, `reservations-queue-${width}-en-XA`);
    await desk.close();
  }
});
