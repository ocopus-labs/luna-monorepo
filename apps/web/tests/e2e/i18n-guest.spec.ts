import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import pg from 'pg';
import { API_URL, passConsent, signIn } from './support';
import { routeFood, storeOwner, tableAt, type StoreSeed } from './store-fixtures';
import { HOURS, saveStorefront } from './guest-customization-fixtures';

/**
 * i18n PR 4: the guest pages and the multilingual menu in Hindi and Marathi,
 * in the browser against the real API (`pos_test`), on the guest host and a
 * single-origin server:
 *
 *   E2E_GUEST_ORIGIN   the guest host (e.g. http://127.0.0.1:5691)
 *   E2E_SINGLE_ORIGIN  a server with the guest env unset (e.g. http://127.0.0.1:5692)
 *   I18N4_SHOTS        optional: a folder for the review screenshots
 *
 * The guest's language (browser → offered list → default), the switch in
 * the header, `?lang`, SSR with no flash of English, translated item,
 * category and option names with fallback, a QR order end to end in Marathi
 * (cart, checkout, tracker, the language stored on the order, the KOT
 * payload's Marathi name), and the owner adding a name in the menu editor
 * and the guest languages in Settings › Guest pages.
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const SINGLE = process.env.E2E_SINGLE_ORIGIN ?? '';
const SHOTS = process.env.I18N4_SHOTS ?? '';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST || !SINGLE, 'needs E2E_GUEST_ORIGIN and E2E_SINGLE_ORIGIN');

type Host = 'guest' | 'single';
const HOSTS: Host[] = ['guest', 'single'];
const online = (host: Host, slug: string) =>
  host === 'guest' ? `${GUEST}/${slug}` : `${SINGLE}/order-online/${slug}`;
const table = (host: Host, slug: string, n: string) =>
  host === 'guest' ? `${GUEST}/${slug}/${n}` : `${SINGLE}/order/${slug}/${n}`;

const BIRYANI = { en: 'Chicken dum biryani', hi: 'चिकन दम बिरयानी', mr: 'चिकन दम बिर्याणी' };
const QUINOA = { en: 'Quinoa power bowl', hi: 'क्विनोआ पावर बाउल', mr: 'क्विनोआ पॉवर बाऊल' };
const LARGE = { hi: 'बड़ा', mr: 'मोठा' };
const MAINS = { hi: 'मुख्य व्यंजन', mr: 'मुख्य जेवण' };
const ANNOUNCE = {
  en: 'Live music this Friday from 8 pm.',
  hi: 'इस शुक्रवार रात 8 बजे से लाइव संगीत।',
  mr: 'या शुक्रवारी रात्री 8 पासून लाइव्ह संगीत.',
};

let seed: StoreSeed;
let enHi: StoreSeed;

async function call<T = unknown>(
  s: StoreSeed,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  return s.host.call<T>(method as never, `/api/v1/business/${s.host.business.id}${path}`, body);
}

async function openAllDay(s: StoreSeed): Promise<void> {
  const allDay = Object.fromEntries(
    Object.keys(HOURS).map((d) => [d, { open: '00:00', close: '23:59', isClosed: false }]),
  );
  await call(s, 'PATCH', '/settings', { businessHours: allDay });
}

test.beforeAll(async () => {
  const t = Date.now();
  seed = await storeOwner(`i18ng-${t}`, 'Rasoi House');
  enHi = await storeOwner(`i18ng-enhi-${t}`, 'Dilli Dhaba');
  await openAllDay(seed);
  await openAllDay(enHi);

  // The owner's names in Hindi and Marathi (Masala dosa stays English only).
  const menu = await call<{ categories: { id: string; name: string }[] }>(seed, 'GET', '/menu');
  const mains = menu.categories.find((c) => c.name === 'Mains')!;
  await call(seed, 'PATCH', `/menu/categories/${mains.id}`, {
    translations: { hi: { name: MAINS.hi }, mr: { name: MAINS.mr } },
  });
  await call(seed, 'PATCH', `/menu/items/${seed.items.biryani}`, {
    translations: {
      hi: { name: BIRYANI.hi, description: 'बासमती, धीमी आँच पर पका चिकन, केसर।' },
      mr: { name: BIRYANI.mr, description: 'बासमती, मंद आचेवर शिजवलेले चिकन, केशर.' },
    },
  });
  const quinoa = await call<{
    item?: {
      modifiers: {
        sizes: { id: string; name: string; price: number; sortOrder: number }[];
        addOns: unknown[];
        removals: string[];
      };
    };
  }>(seed, 'GET', `/menu/items/${seed.items.quinoa}`);
  const mods = quinoa.item!.modifiers;
  await call(seed, 'PATCH', `/menu/items/${seed.items.quinoa}`, {
    translations: { hi: { name: QUINOA.hi }, mr: { name: QUINOA.mr } },
    modifiers: {
      ...mods,
      sizes: mods.sizes.map((s) =>
        s.name === 'Large'
          ? { ...s, translations: { hi: { name: LARGE.hi }, mr: { name: LARGE.mr } } }
          : s,
      ),
    },
  });
  await saveStorefront(seed, {
    languages: { offered: ['en', 'hi', 'mr'], default: 'en' },
    announcement: {
      text: ANNOUNCE.en,
      link: null,
      startsAt: null,
      endsAt: null,
      surfaces: ['online', 'table'],
      translations: { hi: ANNOUNCE.hi, mr: ANNOUNCE.mr },
    },
  });
  await saveStorefront(enHi, { languages: { offered: ['en', 'hi'], default: 'en' } });
});

/** Open a guest page, waiting out the API's per-IP limit (one address renders every page). */
async function open(page: Page, url: string): Promise<void> {
  await page.goto(url);
  for (let attempt = 0; attempt < 3; attempt++) {
    const down = page.locator('[data-testid="store-unavailable"][data-reason="unreachable"]');
    if (!(await down.isVisible().catch(() => false))) break;
    await page.waitForTimeout(11_000);
    await page.goto(url);
  }
  await page.waitForLoadState('networkidle');
}

async function ssr(
  request: APIRequestContext,
  url: string,
  acceptLanguage: string,
): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const res = await request.get(url, { headers: { 'accept-language': acceptLanguage } });
    expect(res.status()).toBe(200);
    const html = await res.text();
    if (!html.includes('data-reason="unreachable"') || attempt === 3) return html;
    await new Promise((r) => setTimeout(r, 11_000));
  }
}

async function guest(browser: Browser, locale: string): Promise<Page> {
  const context = await browser.newContext({
    locale,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await routeFood(page);
  return page;
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

const htmlLang = (page: Page) => page.evaluate(() => document.documentElement.lang);

for (const host of HOSTS) {
  test(`${host}: a Marathi browser gets the store in Marathi on the first response, English where untranslated`, async ({
    request,
  }) => {
    const html = await ssr(request, online(host, seed.slug), 'mr-IN,mr;q=0.9,en;q=0.5');
    expect(html.match(/<html[^>]*>/)?.[0]).toContain('lang="mr"');
    expect(html).toContain(BIRYANI.mr);
    expect(html).toContain(MAINS.mr);
    expect(html).toContain(ANNOUNCE.mr);
    // The page's own words, in Marathi (no flash of English).
    expect(html).toContain('मेनूमध्ये शोधा');
    expect(html).not.toContain('Search the menu');
    // Untranslated: the stored English name.
    expect(html).toContain('Masala dosa');
    // hreflang alternates for each offered language.
    for (const l of ['en', 'hi', 'mr', 'x-default']) expect(html).toContain(`hreflang="${l}"`);

    // An English browser, the same store: English.
    const en = await ssr(request, online(host, seed.slug), 'en-GB,en;q=0.9');
    expect(en.match(/<html[^>]*>/)?.[0]).toContain('lang="en"');
    expect(en).toContain(BIRYANI.en);
    expect(en).toContain('Search the menu');
    // The Marathi name is only in the page data (for a switch), never rendered.
    expect(en).not.toMatch(new RegExp(String.raw`>\s*${BIRYANI.mr}\s*<`));
  });

  test(`${host}: the guest switches language in the header; it holds across reloads and pages`, async ({
    browser,
  }) => {
    const page = await guest(browser, 'mr-IN');
    await open(page, online(host, seed.slug));
    expect(await htmlLang(page)).toBe('mr');
    await expect(page.getByRole('heading', { name: BIRYANI.mr, exact: true })).toBeVisible();
    await shot(page, `${host}-online-mr`);

    await page.getByTestId('guest-language').click();
    await page.getByRole('menuitemcheckbox', { name: 'हिन्दी' }).click();
    await expect(page.getByRole('heading', { name: BIRYANI.hi, exact: true })).toBeVisible();
    expect(await htmlLang(page)).toBe('hi');
    await expect(page.getByText(ANNOUNCE.hi)).toBeVisible();
    await expect(page.getByRole('searchbox', { name: 'मेन्यू में खोजें' })).toBeVisible();

    // Search matches any name: Devanagari finds the dish.
    await page.getByRole('searchbox', { name: 'मेन्यू में खोजें' }).fill('बिरयानी');
    await expect(page.getByRole('heading', { name: BIRYANI.hi, exact: true })).toBeVisible();
    await page.getByRole('searchbox', { name: 'मेन्यू में खोजें' }).fill('');

    await page.reload();
    await page.waitForLoadState('networkidle');
    expect(await htmlLang(page)).toBe('hi');
    await expect(page.getByRole('heading', { name: BIRYANI.hi, exact: true })).toBeVisible();

    // The QR page on the same device keeps the guest's pick.
    await open(page, table(host, seed.slug, tableAt(seed).tableNumber));
    expect(await htmlLang(page)).toBe('hi');
    await expect(page.getByRole('heading', { name: BIRYANI.hi, exact: true })).toBeVisible();

    // Back to English from the switch.
    await page.getByTestId('guest-language').click();
    await page.getByRole('menuitemcheckbox', { name: 'English' }).click();
    await expect(page.getByRole('heading', { name: BIRYANI.en, exact: true })).toBeVisible();
    expect(await htmlLang(page)).toBe('en');
    await page.context().close();
  });
}

test('a business offering only en and hi never serves Marathi', async ({ request, browser }) => {
  for (const host of HOSTS) {
    const html = await ssr(request, online(host, enHi.slug), 'mr-IN,mr;q=0.9');
    expect(html.match(/<html[^>]*>/)?.[0]).toContain('lang="en"');
    const forced = await ssr(request, `${online(host, enHi.slug)}?lang=mr`, 'mr');
    expect(forced.match(/<html[^>]*>/)?.[0]).toContain('lang="en"');
    expect(forced).not.toContain('hreflang="mr"');
    const hindi = await ssr(request, `${online(host, enHi.slug)}?lang=hi`, 'mr');
    expect(hindi.match(/<html[^>]*>/)?.[0]).toContain('lang="hi"');
  }
  const page = await guest(browser, 'mr-IN');
  await open(page, online('guest', enHi.slug));
  await page.getByTestId('guest-language').click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'हिन्दी' })).toBeVisible();
  await expect(page.getByRole('menuitemcheckbox', { name: 'मराठी' })).toHaveCount(0);
  await page.context().close();
});

test('a QR order end to end in Marathi: item, options, cart, checkout, tracker, then the KOT names', async ({
  browser,
}) => {
  const page = await guest(browser, 'mr-IN');
  await open(page, table('guest', seed.slug, tableAt(seed).tableNumber));
  expect(await htmlLang(page)).toBe('mr');

  // The item sheet: the dish, the size block and the option in Marathi.
  await page
    .getByRole('button', { name: `${QUINOA.mr} जोडा` })
    .first()
    .click();
  const sheet = page.getByRole('dialog', { name: QUINOA.mr });
  await expect(sheet.getByRole('heading', { name: 'साईज' })).toBeVisible();
  await sheet.getByText(LARGE.mr, { exact: true }).click();
  // An option with no translation keeps its English name.
  await expect(sheet.getByText('Regular', { exact: true })).toBeVisible();
  await shot(page, 'qr-item-sheet-mr');
  await sheet.getByRole('button', { name: /कार्टमध्ये जोडा/ }).click();

  await page.getByRole('button', { name: /कार्ट पाहा/ }).click();
  const cart = page.getByRole('dialog', { name: 'तुमची ऑर्डर' });
  await expect(cart.getByText(QUINOA.mr, { exact: true })).toBeVisible();
  await expect(cart.getByText(new RegExp(LARGE.mr))).toBeVisible();
  await expect(cart.getByText(/onion नको|बिना onion/)).toHaveCount(0);
  await cart.getByRole('button', { name: /पुढे जा/ }).click();

  // Checkout in Marathi.
  expect(await htmlLang(page)).toBe('mr');
  await page.getByLabel('नाव').fill('Meera');
  await page.getByLabel('मोबाइल नंबर').fill('9876500411');
  await expect(page.getByText(QUINOA.mr).first()).toBeVisible();
  await shot(page, 'qr-checkout-mr');
  await page.getByRole('button', { name: /ऑर्डर रेस्टॉरंटला पाठवा/ }).click();
  await expect(page).toHaveURL(/\/track\/[^/?]+\?placed=1/);
  const token = decodeURIComponent(new URL(page.url()).pathname.split('/').pop() ?? '');

  // The tracker: Marathi words and the dish's Marathi name.
  expect(await htmlLang(page)).toBe('mr');
  await expect(page.getByText(QUINOA.mr).first()).toBeVisible();
  await expect(page.getByText('रेस्टॉरंटला पाठवली').first()).toBeVisible();
  await shot(page, 'qr-tracker-mr');
  await page.context().close();

  // The checkout language is on the order; the line keeps the Marathi name.
  const tracked = (await (await fetch(`${API_URL}/api/v1/public/order/track/${token}`)).json()) as {
    order: { id: string; items: { name: string; translations?: { mr?: { name: string } } }[] };
  };
  expect(tracked.order.items[0]?.name).toBe(QUINOA.en);
  expect(tracked.order.items[0]?.translations?.mr?.name).toBe(QUINOA.mr);
  const db = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await db.connect();
  try {
    const row = await db.query<{ locale: string | null }>(
      `select customer_info->>'locale' as locale from orders where id = $1 and restaurant_id = $2`,
      [tracked.order.id, seed.host.business.id],
    );
    expect(row.rows[0]?.locale).toBe('mr');
  } finally {
    await db.end();
  }

  // The KOT payload a kitchen printer set to Marathi prints from.
  await call(seed, 'POST', `/orders/${tracked.order.id}/accept`).catch(() => undefined);
  const kot = await call<{
    kot: { items: { name: string; translations?: { mr?: { name: string } } }[] };
  }>(seed, 'POST', `/orders/${tracked.order.id}/print-kot`);
  expect(kot.kot.items[0]?.name).toBe(QUINOA.en);
  expect(kot.kot.items[0]?.translations?.mr?.name).toBe(QUINOA.mr);
});

test('the owner adds a Marathi name in the menu editor; guests see it', async ({
  page,
  browser,
}) => {
  await signIn(page, seed.host.email);
  await passConsent(page);
  await page.goto(`${seed.host.business.base}/menu/items/${seed.items.dosa}`);
  await page.waitForLoadState('networkidle');
  const section = page.locator('#item-languages');
  await expect(section.getByRole('heading', { name: 'Names in other languages' })).toBeVisible();
  await section.getByLabel('Name in मराठी').fill('मसाला डोसा');
  await section
    .getByLabel('Description in मराठी')
    .fill('कुरकुरीत डोसा, बटाट्याची भाजी आणि सांबार.');
  await shot(page, 'editor-languages');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText(/saved/i).first()).toBeVisible();

  const guestPage = await guest(browser, 'mr-IN');
  await open(guestPage, online('single', seed.slug));
  await expect(guestPage.getByRole('heading', { name: 'मसाला डोसा', exact: true })).toBeVisible();
  await expect(guestPage.getByText('कुरकुरीत डोसा, बटाट्याची भाजी आणि सांबार.')).toBeVisible();
  await guestPage.context().close();
});

test('Settings › Guest pages: the owner offers Marathi; a Marathi browser then gets it', async ({
  page,
  request,
}) => {
  await signIn(page, enHi.host.email);
  await passConsent(page);
  await page.goto(`${enHi.host.business.base}/settings/guest-pages`);
  await page.waitForLoadState('networkidle');
  const block = page.getByTestId('guest-languages');
  await expect(block).toBeVisible();
  await page.getByTestId('guest-language-mr').click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  // The save bar goes away once the section is saved.
  await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
  const html = await ssr(request, online('guest', enHi.slug), 'mr-IN,mr;q=0.9');
  expect(html.match(/<html[^>]*>/)?.[0]).toContain('lang="mr"');
});
