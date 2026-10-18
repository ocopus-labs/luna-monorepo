import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from '@playwright/test';
import { db, demote, signInAdmin, superAdmin, type Admin } from './admin-fixtures';
import { expectNoA11yViolations, settle } from './support';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import { sessions } from './tables-fixtures';
import { CLOUD, rasoiHouse, routeCover, saveStorefront } from './guest-customization-fixtures';

/**
 * GC4, guest page polish, in the browser against the real API on `pos_test`
 * (guest-customization-plan §8, §12 GC4):
 *
 *   E2E_GUEST_ORIGIN  the guest host (e.g. http://127.0.0.1:5591)
 *   E2E_CLOUD_NAME    the API's Cloudinary cloud (covers are saved on it; the
 *                     browser's requests to it are answered locally)
 *   GC4_SHOTS         optional: a folder for the review screenshots
 *
 * - Owner text is plain text end to end: "<12", a literal "<script>" and
 *   markup are saved as typed, shown as text (never run), and bidi
 *   characters are stripped; the settings preview shows what was saved.
 * - The featured row: one swipeable row on a phone (no lone card for an odd
 *   count), the grid from 768 px.
 * - The themed pages in a Chromium mobile emulation at 800×1280 and 390 px
 *   (the real tablet check is the user's).
 * - "Reset guest page branding": super admin only, a reason code, audited,
 *   and only the named business changes.
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const SHOTS = process.env.GC4_SHOTS ?? '';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST || !CLOUD, 'needs E2E_GUEST_ORIGIN and E2E_CLOUD_NAME');

const PHONE: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};
const TABLET: BrowserContextOptions = {
  viewport: { width: 800, height: 1280 },
  deviceScaleFactor: 1.5,
  isMobile: true,
  hasTouch: true,
};
const DESKTOP: BrowserContextOptions = {
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: 1,
  isMobile: false,
  hasTouch: false,
};

const online = (slug: string) => `${GUEST}/${slug}`;
const table = (slug: string, n: string) => `${GUEST}/${slug}/${n}`;

/** A guest page; waits out the API's per-IP limit (a 429 reads "can't reach"). */
async function guest(
  browser: Browser,
  url: string,
  opts: BrowserContextOptions = PHONE,
): Promise<Page> {
  const ctx = await browser.newContext({ reducedMotion: 'reduce', ...opts });
  const page = await ctx.newPage();
  await routeFood(page);
  await routeCover(page);
  await page.goto(url);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (
      !(await page
        .getByText(/can’t reach the restaurant/)
        .isVisible()
        .catch(() => false))
    )
      break;
    await page.waitForTimeout(11_000);
    await page.goto(url);
  }
  return page;
}

async function ssr(request: APIRequestContext, url: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const res = await request.get(url);
    expect(res.status()).toBe(200);
    const html = await res.text();
    if (!html.includes('can’t reach the restaurant') || attempt === 3) return html;
    await new Promise((r) => setTimeout(r, 11_000));
  }
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((i) => i.decode().catch(() => undefined)));
  });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

// "Kids <12 eat free" plus a script tag and markup, a right-to-left override
// and a zero-width space.
const ANNOUNCE_IN = 'Kids <12 eat free <script>window.__gc4=1</script> \u202Egnp.exe\u200B';
const ANNOUNCE_OUT = 'Kids <12 eat free <script>window.__gc4=1</script> gnp.exe';
const ABOUT = 'Under <18? Ask for the <b>mocktail</b> list. <img src=x onerror="window.__gc4=2">';
const LINK_LABEL = 'Menu <PDF> & drinks';
const FEATURED_TITLE = 'Top <3> picks';

const s = sessions();
let themed: StoreSeed;
let plain: StoreSeed;
let admin: Admin | null = null;

test.beforeAll(async () => {
  test.setTimeout(420_000);
  themed = await rasoiHouse('gc4-rasoi');
  plain = await storeOwner('gc4-plain', 'Chai Corner');
  await saveStorefront(plain, {
    announcement: {
      text: ANNOUNCE_IN,
      link: null,
      startsAt: null,
      endsAt: null,
      surfaces: ['online', 'table'],
    },
    about: ABOUT,
    links: [{ label: LINK_LABEL, url: 'https://chaicorner.in/menu', kind: 'menu' }],
    featured: {
      title: FEATURED_TITLE,
      itemIds: [plain.items.chai, plain.items.latte, plain.items.cake],
    },
  });
});
test.afterAll(async () => {
  await s.close();
  if (admin) await demote(admin.email);
});

test('owner text is plain text: "<12" and a literal <script> are kept, shown as text, never run; bidi stripped', async ({
  browser,
  request,
}) => {
  // What the API stored is what was typed, minus the invisible characters.
  const stored = await plain.host.call<{
    settings: {
      announcement: { text: string };
      about: string;
      links: { label: string }[];
      featured: { title: string };
    };
  }>('GET', `/api/v1/business/${plain.host.business.id}/storefront/settings`);
  expect(stored.settings.announcement.text).toBe(ANNOUNCE_OUT);
  expect(stored.settings.about).toBe(ABOUT);
  expect(stored.settings.links[0]!.label).toBe(LINK_LABEL);
  expect(stored.settings.featured.title).toBe(FEATURED_TITLE);

  // The server HTML escapes it: no raw tag anywhere, in the markup or the
  // hydration data.
  const html = await ssr(request, online(plain.slug));
  expect(html).not.toContain('<script>window.__gc4');
  expect(html).not.toContain('<img src=x');
  expect(html).not.toContain('<b>mocktail');
  expect(html).toContain('Kids &lt;12 eat free &lt;script');

  for (const url of [online(plain.slug), table(plain.slug, plain.tables[0]!.tableNumber)]) {
    const page = await guest(browser, url);
    const strip = page.getByRole('region', { name: 'Announcement' });
    await expect(strip).toContainText(ANNOUNCE_OUT);
    await expect(page.getByRole('heading', { name: FEATURED_TITLE })).toBeVisible();
    // Nothing ran, and no element came out of the owner's text.
    expect(
      await page.evaluate(() => (window as unknown as { __gc4?: number }).__gc4),
    ).toBeUndefined();
    expect(await page.locator('main script, main img[src="x"], main b').count()).toBe(0);
    expect(
      await page.evaluate(() =>
        /[\u202A-\u202E\u2066-\u2069\u200B]/.test(document.body.textContent ?? ''),
      ),
    ).toBe(false);
    await page.context().close();
  }

  // The share description and the About sheet: still literal text.
  const page = await guest(browser, online(plain.slug));
  expect(await page.locator('meta[property="og:description"]').getAttribute('content')).toBe(ABOUT);
  await page
    .getByRole('button', { name: /^About/ })
    .first()
    .click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText(ABOUT);
  expect(await sheet.locator('img[src="x"], b').count()).toBe(0);
  await expect(
    page.getByRole('link', { name: new RegExp(LINK_LABEL.replace(/[<>&]/g, '.')) }).first(),
  ).toBeAttached();
  expect(
    await page.evaluate(() => (window as unknown as { __gc4?: number }).__gc4),
  ).toBeUndefined();
  await page.context().close();

  // The settings preview shows the saved copy, the same as the guest page.
  const owner = await s.page(browser, plain.host.email);
  await owner.setViewportSize({ width: 1280, height: 900 });
  await routeFood(owner);
  await routeCover(owner);
  await owner.goto(`${plain.host.business.base}/settings/guest-pages`);
  await settle(owner);
  await expect(owner.getByRole('textbox', { name: 'Message' })).toHaveValue(ANNOUNCE_OUT, {
    timeout: 20_000,
  });
  await expect
    .poll(() => owner.frames().some((f) => f.url().includes('/guest-pages/preview')), {
      timeout: 20_000,
    })
    .toBe(true);
  const frame = owner.frames().find((f) => f.url().includes('/guest-pages/preview'))!;
  await expect(frame.getByText(ANNOUNCE_OUT)).toBeVisible({ timeout: 20_000 });
});

test('featured row: one swipeable row on a phone (3 picks, no lone card), the grid from 768 px', async ({
  browser,
}) => {
  const cards = (page: Page) => page.getByTestId('featured-row').locator(':scope > li');
  const boxes = async (page: Page) =>
    cards(page).evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width) };
      }),
    );

  // Phone: three cards on one line, equal widths, the row scrolls sideways
  // (the third card peeks) and the page itself never does.
  const phone = await guest(browser, online(themed.slug));
  await expect(cards(phone)).toHaveCount(3);
  const p = await boxes(phone);
  expect(new Set(p.map((b) => b.top)).size).toBe(1);
  expect(new Set(p.map((b) => b.width)).size).toBe(1);
  const row = await phone.getByTestId('featured-row').evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
    overflowX: getComputedStyle(el).overflowX,
    snap: getComputedStyle(el).scrollSnapType,
  }));
  expect(row.overflowX).toBe('auto');
  expect(row.snap).toContain('x');
  expect(row.scrollWidth).toBeGreaterThan(row.clientWidth);
  expect(
    await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  // Every card is reachable: swipe the row to its end.
  await phone.getByTestId('featured-row').scrollIntoViewIfNeeded();
  const before = await cards(phone)
    .nth(2)
    .evaluate((el) => el.getBoundingClientRect().right);
  expect(before).toBeGreaterThan(390);
  await phone.getByTestId('featured-row').evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
  await expect
    .poll(() =>
      cards(phone)
        .nth(2)
        .evaluate((el) => el.getBoundingClientRect().right),
    )
    .toBeLessThanOrEqual(390);
  await expect(cards(phone).nth(2).getByRole('button', { name: /^Add / })).toBeInViewport();
  await expectNoA11yViolations(phone);
  await shot(phone, '390-featured-row');
  await phone.context().close();

  // Tablet and desktop: the grid, all three in one row, no sideways scroll.
  for (const [name, opts] of [
    ['800', TABLET],
    ['1280', DESKTOP],
  ] as const) {
    const page = await guest(browser, online(themed.slug), opts);
    await expect(cards(page)).toHaveCount(3);
    expect(
      await page.getByTestId('featured-row').evaluate((el) => getComputedStyle(el).display),
    ).toBe('grid');
    const b = await boxes(page);
    expect(new Set(b.map((x) => x.top)).size).toBe(1);
    await shot(page, `${name}-featured-row`);
    await page.context().close();
  }
});

test('themed pages in a mobile emulation at 800×1280 and 390 px: font, accent, cover, no sideways scroll', async ({
  browser,
}) => {
  for (const [name, opts] of [
    ['800x1280', TABLET],
    ['390', PHONE],
  ] as const) {
    for (const [surface, url] of [
      ['online', online(themed.slug)],
      ['table', table(themed.slug, themed.tables[0]!.tableNumber)],
    ] as const) {
      const page = await guest(browser, url, opts);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCSS(
        'font-family',
        /Fraunces Variable/,
      );
      expect(
        await page.evaluate(() => document.documentElement.hasAttribute('data-guest-accent')),
      ).toBe(true);
      expect(
        await page.evaluate(() => document.fonts.check('600 26px "Fraunces Variable"', 'Rasoi')),
      ).toBe(true);
      // Body copy stays on Inter.
      expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain(
        'Inter',
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      if (surface === 'online') await expect(page.locator('picture img').first()).toBeVisible();
      await shot(page, `${name}-${surface}-themed`);
      await page.context().close();
    }
  }
});

test('admin: "Reset guest page branding" is super admin only, needs a reason code, is audited, touches one business', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const resetPath = `/api/v1/admin/businesses/${themed.host.business.id}/storefront/reset`;

  // The owner (and so any business member) is refused.
  await expect(themed.host.call('POST', resetPath, { reasonCode: 'complaint' })).rejects.toThrow(
    /: 403/,
  );

  admin = await superAdmin('gc4-admin', 'GC4 Admin');
  const ctx = await browser.newContext({ reducedMotion: 'reduce', ...DESKTOP });
  const page = await ctx.newPage();
  await signInAdmin(page, admin);
  await page.goto(`/admin/businesses/${themed.host.business.id}`);
  await expect(page.getByRole('heading', { name: 'Rasoi House', level: 1 })).toBeVisible({
    timeout: 20_000,
  });

  await page.getByRole('button', { name: 'Reset guest page branding' }).click();
  const dialog = page.getByRole('dialog', { name: /Reset guest page branding for Rasoi House/ });
  await expect(dialog).toBeVisible();
  await expectNoA11yViolations(page);
  // No reason: refused in place, nothing sent.
  await dialog.getByRole('button', { name: 'Reset branding' }).click();
  await expect(dialog.getByText('Choose a reason.')).toBeVisible();
  // "Other" needs a note.
  await dialog.getByRole('button', { name: /^Reason/ }).click();
  await page.getByRole('option', { name: 'Other', exact: true }).click();
  await dialog.getByRole('button', { name: 'Reset branding' }).click();
  await expect(dialog.getByText('Add a note of at least 3 characters.')).toBeVisible();
  await dialog.getByRole('button', { name: /^Reason/ }).click();
  await page.getByRole('option', { name: 'Phishing or malware link' }).click();
  await dialog.getByRole('textbox', { name: 'Note' }).fill('Ticket GC4-17');
  await shot(page, '1280-admin-reset-dialog');
  await dialog.getByRole('button', { name: 'Reset branding' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Guest page branding reset')).toBeVisible();
  await ctx.close();

  // The platform audit row: reason code, keys only.
  const rows = await db((c) =>
    c.query<{
      action: string;
      reason: string;
      after: { reasonCode: string; clearedKeys: string[] };
      actor_user_id: string;
    }>(
      'select action, reason, after, actor_user_id from platform_audit_logs where restaurant_id = $1 and action = $2',
      [themed.host.business.id, 'admin.storefront.reset'],
    ),
  );
  expect(rows.rows).toHaveLength(1);
  const row = rows.rows[0]!;
  expect(row.reason).toBe('phishing_or_malware: Ticket GC4-17');
  expect(row.after.reasonCode).toBe('phishing_or_malware');
  expect(row.after.clearedKeys).toEqual(
    expect.arrayContaining(['cover', 'announcement', 'about', 'social', 'links']),
  );
  expect(JSON.stringify(row.after)).not.toContain('rasoihouse');

  // Its guest page lost the owner's text, links and cover; the theme stays.
  const g = await guest(browser, online(themed.slug));
  await expect(g.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(g.getByText(/Live music this Friday/)).toHaveCount(0);
  await expect(g.locator('picture img')).toHaveCount(0);
  await expect(g.getByRole('link', { name: /Full menu \(PDF\)/ })).toHaveCount(0);
  expect(await g.evaluate(() => document.documentElement.getAttribute('data-guest-font'))).toBe(
    'serif',
  );
  await g.context().close();

  // The other business is untouched.
  const other = await plain.host.call<{ settings: { announcement: { text: string } | null } }>(
    'GET',
    `/api/v1/business/${plain.host.business.id}/storefront/settings`,
  );
  expect(other.settings.announcement?.text).toBe(ANNOUNCE_OUT);
});
