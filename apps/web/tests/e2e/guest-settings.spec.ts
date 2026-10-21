import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { member } from './catalog-fixtures';
import { upgradeToPro } from './orders-fixtures';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import { CLOUD, coverUrl, identity, routeCover } from './guest-customization-fixtures';
import { sessions } from './tables-fixtures';
import { expectNoA11yViolations, settle } from './support';

/**
 * GC3, Settings › Guest pages with its live preview, in the browser against
 * the real API on `pos_test` (guest-customization-plan §7.2, §12 GC3):
 *
 *   E2E_GUEST_ORIGIN  the guest host of the same web server (e.g. http://127.0.0.1:5491)
 *   E2E_CLOUD_NAME    the API's Cloudinary cloud (a cover must be on it to be
 *                     saved); the upload route and the photo requests are
 *                     answered by the test, so nothing reaches Cloudinary
 *   GC3_SHOTS         optional: a folder for the review screenshots
 *
 * The owner edits theme, cover, announcement, links and featured dishes and
 * watches the preview follow, saves, and the guest page shows it; a manager
 * edits too; staff can't open the screen; bad links get the API's error
 * inline; a concurrent save is a 409 the owner resolves; the tablet (800 px)
 * previews in a drawer; light and dark.
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const SHOTS = process.env.GC3_SHOTS ?? '';
const PHOTO = join(import.meta.dirname, '..', '..', '..', 'marketing', 'public', 'photos', 'home-service-1600.webp');

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST || !CLOUD, 'needs E2E_GUEST_ORIGIN and E2E_CLOUD_NAME');

const s = sessions();
let seed: StoreSeed;
let manager: { email: string };
let staff: { email: string };

test.beforeAll(async () => {
  test.setTimeout(300_000);
  seed = await storeOwner('gc3-owner', 'Rasoi House');
  await identity(seed);
  await upgradeToPro(seed.host);
  manager = await member(seed.host, 'gc3-mgr', 'manager');
  staff = await member(seed.host, 'gc3-staff', 'staff');
});
test.afterAll(() => s.close());

const biz = () => `/api/v1/business/${seed.host.business.id}`;
const url = () => `${seed.host.business.base}/settings/guest-pages`;

async function open(page: Page, width = 1280, height = 900): Promise<void> {
  await page.setViewportSize({ width, height });
  await routeFood(page);
  await routeCover(page);
  await page.goto(url());
  await settle(page);
  await expect(page.getByRole('heading', { name: 'Guest pages', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Theme' })).toBeVisible({ timeout: 20_000 });
}

/** The preview frame once it has rendered the draft. */
async function previewFrame(page: Page): Promise<Frame> {
  await expect
    .poll(() => page.frames().some((f) => f.url().includes('/guest-pages/preview')), { timeout: 20_000 })
    .toBe(true);
  const frame = page.frames().find((f) => f.url().includes('/guest-pages/preview'))!;
  await expect(frame.getByTestId('guest-preview-page')).toBeAttached({ timeout: 20_000 });
  return frame;
}

const rootAttr = (frame: Frame, name: string) =>
  frame.evaluate((n) => document.documentElement.getAttribute(n), name);

/** Answer the cover upload with a URL on our cloud, as the API would after Cloudinary. */
async function routeUpload(page: Page): Promise<void> {
  await page.route('**/storefront/cover', async (route) => {
    const origin = route.request().headers().origin ?? '*';
    const cors = {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'POST, OPTIONS',
    };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify({ url: coverUrl(seed.host.business.id) }),
    });
  });
}

async function shot(page: Page, name: string, fullPage = false): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage });
}

async function save(page: Page): Promise<void> {
  await page.getByTestId('settings-save').click();
  await expect(page.getByText('Settings saved')).toBeVisible();
}

test('owner edits theme, cover, announcement, links and featured; the preview follows; the guest page shows it', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const page = await s.page(browser, seed.host.email);
  await routeUpload(page);
  await open(page);
  const frame = await previewFrame(page);
  await expect(frame.getByRole('heading', { name: 'Rasoi House' })).toBeVisible();

  // Theme: own colour, readout, serif headings, forced mode left on Automatic.
  await page.getByRole('switch', { name: 'Use my own colour' }).click();
  await page.getByTestId('accent-hex').fill('#1d4ed8');
  await expect(page.getByTestId('accent-readout')).toContainText('passes the AA contrast check');
  await page.getByRole('radio', { name: /^Serif/ }).click();
  await expect.poll(() => rootAttr(frame, 'data-guest-font')).toBe('serif');
  await expect.poll(() => rootAttr(frame, 'data-guest-accent')).toBe('');

  // A colour close to the error red warns but doesn't block.
  await page.getByTestId('accent-hex').fill('#dc2626');
  await expect(page.getByTestId('accent-near-status')).toBeVisible();
  await page.getByTestId('accent-hex').fill('#1d4ed8');
  await expect(page.getByTestId('accent-near-status')).toHaveCount(0);

  // Cover: uploaded (answered locally), both crops shown, then in the preview.
  await page.getByRole('group', { name: 'Cover photo', exact: true }).locator('input[type=file]').setInputFiles(PHOTO);
  await expect(page.getByText('Phones', { exact: true })).toBeVisible();
  await expect(page.getByText('Larger screens', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Photo description' }).fill('The dining room on a busy evening');
  await expect(frame.locator('img[alt="The dining room on a busy evening"]')).toBeAttached();

  // Announcement.
  const text = 'Live music this Friday from 8 pm';
  await page.getByRole('textbox', { name: 'Message' }).fill(text);
  await expect(frame.getByText(text)).toBeVisible();
  await expect(page.getByTestId('announce-window')).toHaveText(/Guests see it now/);

  // Social: tidied to the canonical address on leaving the field.
  const ig = page.getByTestId('social-instagram');
  await ig.fill('@rasoihouse');
  await ig.blur();
  await expect(ig).toHaveValue('https://www.instagram.com/rasoihouse/');
  await expect(page.getByText('Guests go to https://www.instagram.com/rasoihouse/')).toBeVisible();

  // An extra link.
  await page.getByRole('button', { name: 'Add link' }).click();
  await page.getByRole('textbox', { name: 'Label' }).fill('Full menu (PDF)');
  const linkUrl = page.locator('#links').getByRole('textbox', { name: 'Link', exact: true });
  await linkUrl.fill('rasoihouse.in/menu.pdf');
  await linkUrl.blur();
  await expect(linkUrl).toHaveValue('https://rasoihouse.in/menu.pdf');

  // Featured: two dishes from the menu, titled.
  for (const dish of ['Masala dosa', 'Paneer tikka']) {
    const box = page.locator('#featured').getByRole('combobox');
    // Bits' combobox opens on typing, not on a programmatic fill.
    await box.click();
    await page.keyboard.type(dish.split(' ')[0]!, { delay: 40 });
    await page.getByRole('option', { name: new RegExp(dish) }).click();
  }
  await page.getByRole('textbox', { name: 'Row title' }).fill('House favourites');
  await expect(frame.getByRole('heading', { name: 'House favourites' })).toBeVisible();

  // Table surface: the cover is off there by default, the announcement shows.
  await page.locator('[data-testid=guest-preview]').getByRole('radio', { name: 'Table' }).click();
  await expect(frame.getByTestId('guest-preview-page')).toHaveAttribute('data-surface', 'table');
  await expect(frame.locator('img[alt="The dining room on a busy evening"]')).toHaveCount(0);
  await expect(frame.getByText(text)).toBeVisible();
  await page.locator('[data-testid=guest-preview]').getByRole('radio', { name: 'Online' }).click();

  // Light/dark in the preview.
  await page.locator('[data-testid=guest-preview]').getByRole('radio', { name: 'Dark' }).click();
  await expect.poll(() => frame.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true);
  await shot(page, '1280-owner-dark-preview');
  await page.locator('[data-testid=guest-preview]').getByRole('radio', { name: 'Light' }).click();
  await expect.poll(() => frame.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(false);
  await shot(page, '1280-owner-light');
  await shot(page, '1280-owner-light-full', true);

  await expectNoA11yViolations(page);
  await save(page);

  // What the server stored is the normalised form.
  const stored = await seed.host.call<{
    settings: {
      theme: { accent: string | null; font: string };
      social: Record<string, string>;
      links: unknown[];
      featured: unknown;
      cover: { url: string | null };
    };
  }>(
    'GET',
    `${biz()}/storefront/settings`,
  );
  expect(stored.settings.theme).toMatchObject({ accent: '#1d4ed8', font: 'serif' });
  expect(stored.settings.social.instagram).toBe('https://www.instagram.com/rasoihouse/');
  expect(stored.settings.links).toEqual([
    { label: 'Full menu (PDF)', url: 'https://rasoihouse.in/menu.pdf', kind: 'menu' },
  ]);
  expect(stored.settings.featured).toEqual({
    title: 'House favourites',
    itemIds: [seed.items.dosa, seed.items.paneer],
  });
  expect(stored.settings.cover.url).toBe(coverUrl(seed.host.business.id));

  // The guest page wears it.
  const guest = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const g = await guest.newPage();
  await routeFood(g);
  await routeCover(g);
  // The guest page's server render shares the API's per-IP limit with the
  // whole run (100 per 10 s): a 429 shows "We can't reach the restaurant".
  // Wait it out and reload, as the GC2 suite does.
  await g.goto(`${GUEST}/${seed.slug}`);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!(await g.getByText(/can’t reach the restaurant/).isVisible().catch(() => false))) break;
    await g.waitForTimeout(11_000);
    await g.goto(`${GUEST}/${seed.slug}`);
  }
  await expect(g.getByText(text)).toBeVisible();
  await expect(g.getByRole('heading', { name: 'House favourites' })).toBeVisible();
  expect(await g.evaluate(() => document.documentElement.getAttribute('data-guest-font'))).toBe('serif');
  expect(await g.evaluate(() => document.documentElement.hasAttribute('data-guest-accent'))).toBe(true);
  await expect(g.locator('img[alt="The dining room on a busy evening"]')).toBeAttached();
  await guest.close();
});

test('bad links get the same error inline as the API sends', async ({ browser }) => {
  const page = await s.page(browser, seed.host.email);
  await open(page);
  const fb = page.getByTestId('social-facebook');
  await fb.fill('facebook.com.evil.io/rasoi');
  await fb.blur();
  await expect(page.locator('#social')).toContainText("That site can't be linked from your guest pages.");
  const ig = page.getByTestId('social-instagram');
  await ig.fill('https://www.instagram.com/rasoihouse/');

  await page.getByRole('button', { name: 'Add link' }).click();
  const linkUrl = page.locator('#links').getByRole('textbox', { name: 'Link', exact: true }).last();
  await linkUrl.fill('http://rasoihouse.in/book');
  await linkUrl.blur();
  await expect(page.locator('#links')).toContainText('Check that link. Enter a full https address for that site.');
  const label = page.locator('#links').getByRole('textbox', { name: 'Label' }).last();
  await label.focus();
  await label.blur();
  await expect(page.locator('#links')).toContainText('Add a label guests will read.');

  // The API refuses the same inputs with the same codes.
  const current = await seed.host.call<{ version: number }>('GET', `${biz()}/storefront/settings`);
  for (const body of [
    { social: { facebook: 'facebook.com.evil.io/rasoi' } },
    { links: [{ label: 'Book', url: 'http://rasoihouse.in/book', kind: 'booking' }] },
  ]) {
    const error = await seed.host
      .call('PUT', `${biz()}/storefront/settings`, { ...body, expectedVersion: current.version })
      .then(() => null)
      .catch((e: unknown) => String(e));
    expect(error).toMatch(/STOREFRONT_LINK_(HOST_NOT_ALLOWED|INVALID)/);
  }

  // Save is held until they're fixed.
  await page.getByTestId('settings-save').click();
  await expect(page.getByText('Settings saved')).toHaveCount(0);
  await page.getByRole('button', { name: 'Discard' }).click();
});

test('a concurrent save is a 409 that keeps the edits until Reload', async ({ browser }) => {
  const page = await s.page(browser, seed.host.email);
  await open(page);
  await page.getByRole('textbox', { name: 'About your place' }).fill('Slow-cooked dals and tandoor breads.');

  const current = await seed.host.call<{ version: number }>('GET', `${biz()}/storefront/settings`);
  await seed.host.call('PUT', `${biz()}/storefront/settings`, {
    about: 'Changed by someone else.',
    expectedVersion: current.version,
  });

  await page.getByTestId('settings-save').click();
  await expect(page.getByRole('alert').filter({ hasText: 'Updated elsewhere' })).toBeVisible();
  await expect(page.getByTestId('settings-save')).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'About your place' })).toHaveValue(
    'Slow-cooked dals and tandoor breads.',
  );
  await page.getByRole('button', { name: /^Reload guest pages/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Updated elsewhere' })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'About your place' })).toHaveValue('Changed by someone else.');
});

test('the exact map pin can be hidden for a home kitchen', async ({ browser }) => {
  const page = await s.page(browser, seed.host.email);
  await open(page);
  const pin = page.getByRole('checkbox', { name: 'Show exact map pin' });
  await expect(pin).toBeChecked();
  await pin.click();
  await save(page);
  const stored = await seed.host.call<{ settings: { contactVisibility: { map: boolean; address: boolean } } }>(
    'GET',
    `${biz()}/storefront/settings`,
  );
  expect(stored.settings.contactVisibility).toMatchObject({ map: false, address: true });
  const res = await fetch(`${process.env.E2E_API_URL}/api/v1/order-online/${seed.slug}/config`);
  const config = (await res.json()) as { storefront?: { contact?: Record<string, unknown> } };
  expect(config.storefront?.contact?.map).toBeUndefined();
  expect(config.storefront?.contact?.address).toBeTruthy();
});

test('CX2 Home block: landing and hidden actions save, the Home preview follows, the guest home shows it', async ({
  browser,
}) => {
  const page = await s.page(browser, seed.host.email);
  await open(page);
  await expect(page.getByRole('heading', { name: 'Home page' }).first()).toBeVisible();
  await page.getByTestId('home-landing').getByRole('radio', { name: /^Home page/ }).click();
  await page.getByRole('checkbox', { name: 'Call' }).click();
  // The preview's Home view renders the business home without the hidden action.
  await page.getByTestId('guest-preview').getByRole('radio', { name: 'Home' }).click();
  const frame = await previewFrame(page);
  await expect(frame.getByTestId('guest-preview-page')).toHaveAttribute('data-surface', 'home');
  await expect(frame.getByTestId('store-home')).toBeAttached();
  await expect(frame.getByTestId('home-call')).toHaveCount(0);
  await expect(frame.getByTestId('home-directions')).toBeAttached();
  await save(page);
  const stored = await seed.host.call<{ settings: { home: { landing: string; hidden: string[] } } }>(
    'GET',
    `${biz()}/storefront/settings`,
  );
  expect(stored.settings.home).toEqual({ landing: 'home', hidden: ['call'] });
  const guest = await s.page(browser, seed.host.email);
  await guest.goto(`${GUEST}/${seed.slug}`);
  await expect(guest.getByTestId('store-home')).toBeVisible();
  await expect(guest.getByTestId('home-call')).toHaveCount(0);
  await saveHomeDefaults();
});

async function saveHomeDefaults() {
  const current = await seed.host.call<{ version: number }>('GET', `${biz()}/storefront/settings`);
  await seed.host.call('PUT', `${biz()}/storefront/settings`, {
    expectedVersion: current.version,
    home: { landing: 'auto', hidden: [] },
  });
}

test('a manager edits and saves', async ({ browser }) => {
  const page = await s.page(browser, manager.email);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${seed.host.business.base}/settings`);
  await settle(page);
  // The rail lists it for a manager; the editor itself is full width.
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: /^Guest pages/ }).click();
  await expect(page).toHaveURL(/\/settings\/guest-pages$/);
  await open(page);
  await page.getByRole('textbox', { name: 'Message' }).fill('Kitchen closes at 10:30 pm tonight.');
  await save(page);
  const stored = await seed.host.call<{ settings: { announcement: { text: string } | null } }>(
    'GET',
    `${biz()}/storefront/settings`,
  );
  expect(stored.settings.announcement?.text).toBe('Kitchen closes at 10:30 pm tonight.');
});

test('staff never see the screen', async ({ browser }) => {
  const page = await s.page(browser, staff.email);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(url());
  await settle(page);
  await expect(page.getByRole('heading', { name: 'Settings are for owners and managers' })).toBeVisible();
  await expect(page.getByTestId('guest-preview')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Guest pages/ })).toHaveCount(0);
});

test('tablet (800 px): the preview opens in a drawer', async ({ browser }) => {
  const page = await s.page(browser, seed.host.email);
  await open(page, 800, 1280);
  await expect(page.getByTestId('guest-preview')).toHaveCount(0);
  await shot(page, '800-owner-light');
  await shot(page, '800-owner-light-full', true);
  await page.getByTestId('open-preview').click();
  const drawer = page.getByRole('dialog', { name: 'Preview' });
  await expect(drawer).toBeVisible();
  const frame = await previewFrame(page);
  await expect(frame.getByRole('heading', { name: 'Rasoi House' })).toBeVisible();
  await drawer.getByRole('radio', { name: 'Desktop' }).click();
  await expect(drawer.locator('iframe')).toHaveCSS('width', '1280px');
  await drawer.getByRole('radio', { name: 'Phone' }).click();
  await shot(page, '800-owner-light-drawer');
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
});

test('dark mode screens (1280 and 800)', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce', colorScheme: 'dark' });
  const page = await ctx.newPage();
  const { signIn, passConsent } = await import('./support');
  await signIn(page, seed.host.email);
  await passConsent(page);
  await open(page);
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true);
  await previewFrame(page);
  await shot(page, '1280-owner-dark');
  await expectNoA11yViolations(page);
  await open(page, 800, 1280);
  await shot(page, '800-owner-dark');
  await page.getByTestId('open-preview').click();
  await previewFrame(page);
  await shot(page, '800-owner-dark-drawer');
  await ctx.close();
});
