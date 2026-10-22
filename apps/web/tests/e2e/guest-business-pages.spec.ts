import { expect, test, type Browser, type Page } from '@playwright/test';
import { expectNoA11yViolations } from './support';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import { rasoiHouse, routeCover, saveStorefront } from './guest-customization-fixtures';

/**
 * CX2 (consumer-pages-plan v2 §4–§5): the business home, the browse menu
 * and the dish page, on the guest host (short paths) and a single origin
 * (the app's long paths), against the real API:
 *
 *   E2E_GUEST_ORIGIN   the guest host (PUBLIC_GUEST_ORIGIN)
 *   E2E_SINGLE_ORIGIN  a second server with the guest env unset
 *
 * - `/<slug>` follows the landing rule (auto = ordering while it's on, the
 *   home otherwise; `home` always the home) and never dead-ends;
 * - the home shows only the actions that work and the owner didn't hide;
 * - the menu browses with ordering off; each dish links to its page;
 * - the dish page is shareable: SSR, canonical, share tags with the photo,
 *   indexable only on the guest host; adding from it fills the cart;
 * - the ordering page links rows to dish pages and its sheet offers the
 *   full page; the header has the account button;
 * - Hindi via `?lang=hi`; axe clean in light and dark.
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const SINGLE = process.env.E2E_SINGLE_ORIGIN ?? '';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST || !SINGLE, 'needs E2E_GUEST_ORIGIN and E2E_SINGLE_ORIGIN');

let seed: StoreSeed;
let rasoi: StoreSeed;
const biz = (s: StoreSeed) => `/api/v1/business/${s.host.business.id}`;

test.beforeAll(async () => {
  const tag = Date.now();
  seed = await storeOwner(`guest-cx2-${tag}`, 'Apla Adda');
  rasoi = await rasoiHouse(`guest-cx2-rasoi-${tag}`);
});

async function phone(browser: Browser, scheme: 'light' | 'dark' = 'light'): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    colorScheme: scheme,
    locale: 'en-IN',
  });
  const page = await context.newPage();
  await routeFood(page);
  await routeCover(page);
  return page;
}

/** The guest reads are throttled per IP and route (5 in 2 s); every SSR here comes from one address. */
const pause = () => new Promise((r) => setTimeout(r, 2100));

async function setOrdering(s: StoreSeed, enabled: boolean) {
  await s.host.call('PUT', `${biz(s)}/online-ordering/settings`, { enabled });
}

test('guest host: /<slug> opens ordering (auto, ordering on) with the account button; rows link to dish pages', async ({
  browser,
}) => {
  const page = await phone(browser);
  await page.goto(`${GUEST}/${seed.slug}`);
  await expect(page.getByRole('button', { name: 'Add Masala chai' }).first()).toBeVisible();
  await expect(page.getByTestId('guest-account')).toBeVisible();
  await expect(page.getByTestId('guest-account')).toHaveAccessibleName('Sign in');
  const link = page.getByRole('link', { name: 'Masala chai' }).first();
  await expect(link).toHaveAttribute('href', `/${seed.slug}/i/${seed.items.chai}`);
  // A plain tap opens the sheet in place; the sheet offers the full page.
  await link.click();
  const full = page.getByTestId('item-full-page');
  await expect(full).toBeVisible();
  await full.click();
  await expect(page).toHaveURL(`${GUEST}/${seed.slug}/i/${seed.items.chai}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Masala chai' })).toBeVisible();
  await page.context().close();
});

test('guest host: the dish page is shareable (SSR, canonical, share tags) and adds to the cart', async ({
  browser,
  request,
}) => {
  const res = await request.get(`${GUEST}/${seed.slug}/i/${seed.items.chai}`);
  expect(res.status()).toBe(200);
  const html = await res.text();
  expect(html).toContain('Masala chai');
  expect(html).toContain(`<link rel="canonical" href="${GUEST}/${seed.slug}/i/${seed.items.chai}"`);
  expect(html).toMatch(/<meta property="og:title" content="Masala chai · Apla Adda"/);
  expect(html).toMatch(/<meta property="og:image" content="https:\/\/food\.qa\.example\//);
  expect(html).toMatch(/<meta name="robots" content="index, follow/);
  expect(html).toContain('"@type":"MenuItem"');
  expect(html).not.toContain('aggregateRating');

  const page = await phone(browser);
  await page.goto(`${GUEST}/${seed.slug}/i/${seed.items.chai}`);
  await page.getByTestId('dish-add').click();
  await expect(page.getByTestId('dish-view-cart')).toBeVisible();
  await page.getByTestId('dish-view-cart').click();
  // On a phone the full-page cart (CX4; a wide screen opens the ordering page's cart).
  await expect(page).toHaveURL(`${GUEST}/${seed.slug}/cart`);
  await expect(page.getByRole('main').getByText('Masala chai')).toBeVisible();
  await page.context().close();
});

test('guest host: a dish that is not on the menu is a 404 with the way back', async ({ browser }) => {
  await pause();
  const page = await phone(browser);
  const res = await page.goto(`${GUEST}/${seed.slug}/i/not-a-dish`);
  expect(res?.status()).toBe(404);
  await expect(page.getByTestId('dish-not-found')).toBeVisible();
  await page.getByTestId('dish-not-found').getByRole('link', { name: 'See the full menu' }).click();
  await expect(page).toHaveURL(`${GUEST}/${seed.slug}/menu`);
  await page.context().close();
});

test('guest host: /<slug>/home and the browse menu', async ({ browser }) => {
  const page = await phone(browser);
  await page.goto(`${GUEST}/${seed.slug}/home`);
  await expect(page.getByTestId('store-home')).toBeVisible();
  await expect(page.getByTestId('home-order')).toHaveAttribute('href', `/${seed.slug}/order`);
  await page.getByTestId('home-menu').click();
  await expect(page).toHaveURL(`${GUEST}/${seed.slug}/menu`);
  await expect(page.getByTestId('browse-menu')).toBeVisible();
  // Browse only: no ADD; sold out still listed.
  await expect(page.getByRole('button', { name: /^Add / })).toHaveCount(0);
  await expect(page.getByText('Hakka noodles')).toBeVisible();
  await expect(page.getByTestId('menu-order-pill')).toHaveAttribute('href', `/${seed.slug}/order`);
  // Sections in the sticky bar.
  await page.getByRole('navigation', { name: 'Menu sections' }).getByRole('button', { name: 'Desserts' }).click();
  await expect(page.getByRole('heading', { name: /Desserts/ })).toBeInViewport();
  // Search.
  await page.getByRole('searchbox').fill('chai');
  await expect(page.getByRole('link', { name: 'Masala chai' })).toBeVisible();
  await page.getByRole('link', { name: 'Masala chai' }).click();
  await expect(page).toHaveURL(`${GUEST}/${seed.slug}/i/${seed.items.chai}`);
  await page.context().close();
});

test('ordering off: /<slug> is the home, the menu and dishes browse, checkout links home', async ({
  browser,
}) => {
  await setOrdering(seed, false);
  await pause();
  try {
    const page = await phone(browser);
    await page.goto(`${GUEST}/${seed.slug}`);
    await expect(page.getByTestId('store-home')).toBeVisible();
    await expect(page.getByTestId('home-order')).toHaveCount(0);
    // CX3: the account works with ordering off, so its button shows.
    await expect(page.getByTestId('guest-account')).toHaveAccessibleName('Sign in');
    await page.getByTestId('home-menu').click();
    await expect(page.getByTestId('browse-menu')).toBeVisible();
    await expect(page.getByTestId('menu-order-pill')).toHaveCount(0);
    await page.getByRole('link', { name: 'Quinoa power bowl' }).click();
    await expect(page.getByTestId('dish-page')).toBeVisible();
    // No adding; the choices are listed to read.
    await expect(page.getByTestId('dish-add')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Size' })).toBeVisible();
    // /order is the home too, and checkout says why with the way back.
    await page.goto(`${GUEST}/${seed.slug}/order`);
    await expect(page.getByTestId('store-home')).toBeVisible();
    await page.goto(`${GUEST}/${seed.slug}/checkout`);
    await expect(page.getByTestId('store-unavailable')).toHaveAttribute('data-reason', 'disabled');
    await page.getByRole('link', { name: 'Back to Apla Adda' }).click();
    await expect(page.getByTestId('store-home')).toBeVisible();
    await page.context().close();
  } finally {
    await setOrdering(seed, true);
  }
});

test('landing "home" and hidden actions; LocalBusiness data without a rating', async ({ browser, request }) => {
  await saveStorefront(rasoi, { home: { landing: 'home', hidden: ['call'] } });
  const html = await (await request.get(`${GUEST}/${rasoi.slug}`)).text();
  // The test owners are cafes: schema.org's CafeOrCoffeeShop (a Restaurant for a restaurant).
  expect(html).toContain('"@type":"CafeOrCoffeeShop"');
  expect(html).toContain(`"hasMenu":"${GUEST}/${rasoi.slug}/menu"`);
  expect(html).toContain('"telephone"');
  expect(html).not.toContain('aggregateRating');
  expect(html).toContain(`<link rel="canonical" href="${GUEST}/${rasoi.slug}"`);

  const page = await phone(browser);
  await page.goto(`${GUEST}/${rasoi.slug}`);
  await expect(page.getByTestId('store-home')).toBeVisible();
  await expect(page.getByTestId('home-order')).toBeVisible();
  await expect(page.getByTestId('home-call')).toHaveCount(0);
  await expect(page.getByTestId('home-directions')).toBeVisible();
  await expect(page.getByTestId('home-about')).toContainText('family kitchen');
  await expect(page.getByTestId('home-featured-row').getByRole('link')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: 'Opening hours' })).toBeVisible();
  await page.context().close();
  await saveStorefront(rasoi, { home: { landing: 'auto', hidden: [] } });
});

test('Hindi: ?lang=hi on the home and the menu', async ({ browser }) => {
  await saveStorefront(rasoi, { languages: { offered: ['en', 'hi', 'mr'], default: 'en' } });
  const page = await phone(browser);
  await page.goto(`${GUEST}/${rasoi.slug}/home?lang=hi`);
  await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
  await expect(page.getByTestId('home-menu')).toContainText('मेन्यू देखें');
  await page.getByTestId('home-menu').click();
  await expect(page.getByTestId('browse-menu')).toBeVisible();
  await expect(page.getByRole('link', { name: 'मेन्यू प्रिंट करें' }).or(page.getByRole('button', { name: 'मेन्यू प्रिंट करें' }))).toBeVisible();
  await page.context().close();
});

test('single origin: the long paths work and stay out of search', async ({ browser, request }) => {
  for (const path of [`/order-online/${seed.slug}/home`, `/order-online/${seed.slug}/menu`, `/order-online/${seed.slug}/i/${seed.items.chai}`]) {
    const res = await request.get(`${SINGLE}${path}`);
    expect(res.status(), path).toBe(200);
    const html = await res.text();
    expect(html, path).toContain('<meta name="robots" content="noindex"');
  }
  const page = await phone(browser);
  await page.goto(`${SINGLE}/order-online/${seed.slug}/menu`);
  await expect(page.getByRole('link', { name: 'Masala chai' })).toHaveAttribute(
    'href',
    `/order-online/${seed.slug}/i/${seed.items.chai}`,
  );
  await page.goto(`${SINGLE}/order-online/${seed.slug}`);
  await expect(page.getByRole('button', { name: 'Add Masala chai' }).first()).toBeVisible();
  await page.context().close();
});

test('axe: home, menu and dish in light and dark', async ({ browser }) => {
  for (const scheme of ['light', 'dark'] as const) {
    const page = await phone(browser, scheme);
    for (const path of [`/${rasoi.slug}/home`, `/${rasoi.slug}/menu`, `/${rasoi.slug}/i/${rasoi.items.biryani}`, `/${seed.slug}/home`]) {
      await page.goto(`${GUEST}${path}`);
      await page.waitForLoadState('networkidle');
      await expectNoA11yViolations(page);
    }
    await page.context().close();
  }
});
