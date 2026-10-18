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
import { expectNoA11yViolations } from './support';
import { routeFood, storeOwner, tableAt, type StoreSeed } from './store-fixtures';
import { onlineTakeaway } from './public-trackers-fixtures';
import {
  CLOUD,
  HOURS,
  kokumCafe,
  rasoiHouse,
  routeCover,
  saffronLane,
  type ThemedSeed,
} from './guest-customization-fixtures';

/**
 * GC2, the guest pages wearing the owner's Guest pages settings, in the
 * browser against the real API, on both the guest host and a single-origin
 * server (guest-customization-plan §7.1, §11):
 *
 *   E2E_GUEST_ORIGIN   the guest host (e.g. http://127.0.0.1:5391)
 *   E2E_SINGLE_ORIGIN  a server with the guest env unset (e.g. http://127.0.0.1:5392)
 *   E2E_CLOUD_NAME     the API's Cloudinary cloud (covers are saved on it; the
 *                      browser's requests to it are answered locally)
 *   GC2_SHOTS          optional: a folder for the review screenshots
 *
 * Theme on <html> in the first response, the heading font, cover crops (and
 * the fallback to the original when a crop is refused), the announcement and
 * its flash-free dismissal, the About sheet with a lazy map, featured picks,
 * footer links, share tags, the tracker and privacy pages, forced modes,
 * axe in light and dark with strong accents, and layout shift.
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const SINGLE = process.env.E2E_SINGLE_ORIGIN ?? '';
const SHOTS = process.env.GC2_SHOTS ?? '';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST || !SINGLE || !CLOUD, 'needs E2E_GUEST_ORIGIN, E2E_SINGLE_ORIGIN and E2E_CLOUD_NAME');

type Host = 'guest' | 'single';
const HOSTS: Host[] = ['guest', 'single'];

function online(host: Host, slug: string): string {
  return host === 'guest' ? `${GUEST}/${slug}` : `${SINGLE}/order-online/${slug}`;
}
function table(host: Host, slug: string, n: string): string {
  return host === 'guest' ? `${GUEST}/${slug}/${n}` : `${SINGLE}/order/${slug}/${n}`;
}
function tracker(host: Host, token: string): string {
  return host === 'guest' ? `${GUEST}/track/${token}` : `${SINGLE}/order/track/${token}`;
}
function privacy(host: Host, slug: string): string {
  return `${host === 'guest' ? GUEST : SINGLE}/privacy/${slug}`;
}

const PHONE: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};
const DESKTOP: BrowserContextOptions = {
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: 1,
  isMobile: false,
  hasTouch: false,
};

async function guestPage(
  browser: Browser,
  opts: BrowserContextOptions & { strictMiss?: boolean } = {},
): Promise<Page> {
  const { strictMiss, ...context } = opts;
  const ctx = await browser.newContext({ reducedMotion: 'reduce', ...PHONE, ...context });
  const page = await ctx.newPage();
  await routeFood(page);
  await routeCover(page, { strictMiss });
  return page;
}

/**
 * Open a guest page. The whole suite's server renders come from one address,
 * so the API's per-IP limit (100 per 10 s) can answer one with 429, which
 * the page shows as "We can't reach the restaurant"; wait it out and reload.
 */
async function open(page: Page, url: string): Promise<void> {
  await page.goto(url);
  for (let attempt = 0; attempt < 3; attempt++) {
    const down = page.getByText(/can’t reach the restaurant/);
    if (!(await down.isVisible().catch(() => false))) return;
    await page.waitForTimeout(11_000);
    await page.goto(url);
  }
}

/** The server HTML of a guest page, waiting out the per-IP limit like `open`. */
async function ssr(request: APIRequestContext, url: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const res = await request.get(url);
    expect(res.status()).toBe(200);
    const html = await res.text();
    if (!html.includes('can’t reach the restaurant') || attempt === 3) return html;
    await new Promise((r) => setTimeout(r, 11_000));
  }
}

async function shot(page: Page, name: string, fullPage = true): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForLoadState('networkidle');
  // Images decoded, fonts in: the shot shows what a guest sees.
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => i.addEventListener('load', r, { once: true }))),
    );
  });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage });
}

let rasoi: ThemedSeed;
let saffron: ThemedSeed;
let kokum: ThemedSeed;
let plain: StoreSeed;
let token: string;

test.beforeAll(async () => {
  const t = Date.now();
  rasoi = await rasoiHouse(`gc2-rasoi-${t}`);
  saffron = await saffronLane(`gc2-saffron-${t}`);
  kokum = await kokumCafe(`gc2-kokum-${t}`);
  plain = await storeOwner(`gc2-plain-${t}`, 'The Kitchen');
  // The tracker needs one order, and checkout refuses a closed store: open
  // all day while it is placed, then back to the real hours (the About sheet
  // test reads them), so the suite passes at any time of day.
  const settingsPath = `/api/v1/business/${rasoi.host.business.id}/settings`;
  const allDay = Object.fromEntries(
    Object.keys(HOURS).map((d) => [d, { open: '00:00', close: '23:59', isClosed: false }]),
  );
  await rasoi.host.call('PATCH', settingsPath, { businessHours: allDay });
  token = (await onlineTakeaway({ host: rasoi.host, slug: rasoi.slug, dosa: rasoi.items.dosa as string }))
    .trackingToken;
  await rasoi.host.call('PATCH', settingsPath, { businessHours: HOURS });
});

for (const host of HOSTS) {
  test(`${host}: the first response already wears the theme (no flash)`, async ({ request }) => {
    const html = await ssr(request, online(host, rasoi.slug));
    const root = html.match(/<html[^>]*>/)?.[0] ?? '';
    expect(root).toContain('data-guest-font="serif"');
    expect(root).toMatch(/data-guest-accent style="--ga-p:oklch\([\d. ]+\);--ga-pf:/);
    expect(root).not.toContain('data-guest-theme');
    // The cover's art direction and priority are in the server HTML.
    expect(html).toMatch(/<picture><source media="\(min-width: 64rem\)" srcset="[^"]*ar_4:1/);
    expect(html).toMatch(/<img[^>]*ar_2:1[^>]*fetchpriority="high"/);
    expect(html).toContain('Live music this Friday from 8 pm');
    // The chosen heading font is preloaded; the others are never named.
    expect(html).toMatch(/<link rel="preload" as="font" type="font\/woff2" href="[^"]*fraunces[^"]*"/i);
    expect(html).not.toMatch(/rel="preload"[^>]*(nunito|outfit)/i);
    // Share tags: the cover's share crop.
    expect(html).toMatch(/<meta property="og:image" content="[^"]*ar_1\.91[^"]*"/);
    expect(html).toContain('<meta property="og:title" content="Rasoi House"');

    const forced = await ssr(request, online(host, saffron.slug));
    expect(forced.match(/<html[^>]*>/)?.[0]).toContain('data-guest-theme="dark"');
  });

  test(`${host}: Rasoi House online — accent, font, cover, announcement, featured, footer`, async ({ browser }) => {
    const page = await guestPage(browser);
    await open(page, online(host, rasoi.slug));
    await page.waitForLoadState('networkidle');
    const root = page.locator('html');
    await expect(root).toHaveAttribute('data-guest-accent', '');
    const primary = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim());
    expect(primary).toMatch(/^oklch\(/);
    const font = await page.evaluate(async () => {
      await document.fonts.ready;
      return {
        family: getComputedStyle(document.querySelector('h1')!).fontFamily,
        loaded: document.fonts.check('600 26px "Fraunces Variable"', 'Rasoi'),
        body: getComputedStyle(document.body).fontFamily,
      };
    });
    expect(font.family).toContain('Fraunces Variable');
    expect(font.loaded).toBe(true);
    expect(font.body).toContain('Inter');

    const cover = page.locator('picture img');
    await expect(cover).toHaveAttribute('alt', 'The dining room on a busy evening');
    expect(await cover.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);

    const announcement = page.getByRole('region', { name: 'Announcement' });
    await expect(announcement).toContainText('Live music this Friday');
    await expect(announcement.getByRole('link', { name: /Details/ })).toHaveAttribute(
      'rel',
      'noopener noreferrer nofollow ugc',
    );

    const featured = page.locator('section[aria-labelledby="rec-title"]');
    await expect(featured.getByRole('heading')).toHaveText('Chef’s picks');
    await expect(featured.locator('li p.line-clamp-2')).toHaveText([
      'Chicken dum biryani',
      'Paneer tikka',
      'Masala dosa',
    ]);
    await expect(page.getByRole('button', { name: 'Surprise me' })).toBeVisible();

    const footer = page.locator('footer');
    await expect(footer.getByRole('link', { name: /Full menu \(PDF\)/ })).toHaveAttribute('target', '_blank');
    await expect(footer).toContainText('14 Koregaon Park Road, Pune, Maharashtra 411001');
    const social = footer.getByRole('list', { name: 'Follow Rasoi House' });
    await expect(social.getByRole('link')).toHaveCount(4);
    await expect(social.getByRole('link', { name: 'Instagram, opens in a new tab' })).toHaveAttribute(
      'href',
      'https://www.instagram.com/rasoihouse/',
    );
    await expect(social.getByRole('link', { name: 'WhatsApp, opens in a new tab' })).toHaveAttribute(
      'href',
      'https://wa.me/919876543210',
    );
    await page.context().close();
  });

  test(`${host}: QR table page — cover hidden by default, announcement and featured shown`, async ({ browser }) => {
    const page = await guestPage(browser);
    await open(page, table(host, rasoi.slug, tableAt(rasoi).tableNumber));
    await page.waitForLoadState('networkidle');
    await expect(page.locator('html')).toHaveAttribute('data-guest-font', 'serif');
    await expect(page.locator('picture')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Announcement' })).toContainText('Live music');
    await expect(page.locator('#rec-title')).toHaveText('Chef’s picks');
    await page.context().close();
  });
}

test('the announcement stays dismissed across reloads, and is never in the HTML again', async ({ browser }) => {
  const page = await guestPage(browser);
  const url = online('guest', rasoi.slug);
  await open(page, url);
  const strip = page.getByRole('region', { name: 'Announcement' });
  await expect(strip).toBeVisible();
  await strip.getByRole('button', { name: 'Dismiss announcement' }).click();
  await expect(strip).toHaveCount(0);
  const reload = await page.reload();
  // The server left it out of the markup: not even the first paint shows it
  // (no flash). Its text may still ride in the page data, which the strip
  // checks against the dismissed id.
  const body = (await reload?.text()) ?? '';
  expect(body).not.toContain('aria-label="Announcement"');
  expect(body.split('<script')[0]).not.toContain('Live music this Friday');
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('region', { name: 'Announcement' })).toHaveCount(0);
  // Another business's announcement is unaffected (one cookie per business).
  await open(page, table('guest', saffron.slug, tableAt(saffron).tableNumber));
  await expect(page.getByRole('region', { name: 'Announcement' })).toContainText('Kitchen closes');
  await page.context().close();
});

test('About sheet: about, hours, contact, links; the map loads only when it opens', async ({ browser }) => {
  const page = await guestPage(browser);
  let tiles = 0;
  let leaflet = 0;
  page.on('request', (r) => {
    if (r.url().includes('tile.openstreetmap.org')) tiles++;
    if (/leaflet/i.test(r.url())) leaflet++;
  });
  await open(page, online('guest', rasoi.slug));
  await page.waitForLoadState('networkidle');
  expect(tiles).toBe(0);
  expect(leaflet).toBe(0);
  await page.getByRole('button', { name: 'About Rasoi House' }).click();
  const sheet = page.getByRole('dialog', { name: 'Rasoi House' });
  await expect(sheet).toContainText('A family kitchen in Koregaon Park');
  await expect(sheet.getByRole('heading', { name: 'Opening hours' })).toBeVisible();
  await expect(sheet).toContainText('11 am – 11:30 pm');
  await expect(sheet.getByRole('link', { name: /Directions/ })).toHaveAttribute(
    'href',
    'https://www.google.com/maps/dir/?api=1&destination=18.5362,73.8939',
  );
  await expect(sheet.getByRole('link', { name: /98765 43210/ })).toHaveAttribute('href', 'tel:+919876543210');
  await expect(sheet.getByRole('link', { name: /hello@rasoihouse\.in/ })).toHaveAttribute(
    'href',
    'mailto:hello@rasoihouse.in',
  );
  await expect(sheet.getByRole('link', { name: /Book a table/ })).toHaveAttribute('href', 'https://rasoihouse.in/book');
  await expect.poll(() => tiles, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(leaflet).toBeGreaterThan(0);
  await shot(page, 'rasoi-about-sheet-phone-light', false);
  await sheet.getByRole('heading', { name: 'Contact' }).scrollIntoViewIfNeeded();
  await shot(page, 'rasoi-about-sheet-phone-light-2', false);
  await expectNoA11yViolations(page);
  await page.context().close();
});

test('a refused crop (presets not allow-listed yet) falls back to the original upload', async ({ browser }) => {
  const page = await guestPage(browser, { strictMiss: true });
  await open(page, online('single', rasoi.slug));
  await page.waitForLoadState('networkidle');
  const img = page.locator('img[alt="The dining room on a busy evening"]');
  await expect(img).toHaveAttribute('src', /\/image\/upload\/v1760000000\//);
  expect(await img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  const box = await img.boundingBox();
  expect(box && Math.round(box.width / box.height)).toBe(2);
  await page.context().close();
});

test('forced dark on a phone with a light OS, and forced light on a dark one', async ({ browser }) => {
  const dark = await guestPage(browser, { colorScheme: 'light' });
  await open(dark, online('guest', saffron.slug));
  await expect(dark.locator('html')).toHaveClass(/\bdark\b/);
  await expect(dark.locator('html')).toHaveAttribute('data-guest-theme', 'dark');
  await dark.waitForLoadState('networkidle');
  await expectNoA11yViolations(dark);
  await dark.context().close();

  const light = await guestPage(browser, { colorScheme: 'dark' });
  await open(light, online('guest', kokum.slug));
  await expect(light.locator('html')).not.toHaveClass(/\bdark\b/);
  await light.waitForLoadState('networkidle');
  // Owner switches: no recommended row, no Surprise me, the cover on the QR page too.
  await expect(light.locator('#rec-title')).toHaveCount(0);
  await expect(light.getByRole('button', { name: 'Surprise me' })).toHaveCount(0);
  await expectNoA11yViolations(light);
  await open(light, table('guest', kokum.slug, tableAt(kokum).tableNumber));
  await expect(light.locator('picture img')).toHaveAttribute('loading', 'lazy');
  await light.context().close();
});

test('axe: themed pages in light and dark, the yellow and near-white accents', async ({ browser }) => {
  for (const [seed, scheme] of [
    [rasoi, 'light'],
    [rasoi, 'dark'],
    [saffron, 'light'],
    [kokum, 'dark'],
  ] as const) {
    const page = await guestPage(browser, { colorScheme: scheme });
    await open(page, online('guest', seed.slug));
    await page.waitForLoadState('networkidle');
    await expectNoA11yViolations(page);
    await open(page, table('guest', seed.slug, tableAt(seed).tableNumber));
    await page.waitForLoadState('networkidle');
    await expectNoA11yViolations(page);
    await page.context().close();
  }
});

test('the tracker and the privacy page wear the theme; the tracker shows the social links', async ({ browser }) => {
  for (const host of HOSTS) {
    const page = await guestPage(browser);
    await open(page, tracker(host, token));
    await expect(page.locator('html')).toHaveAttribute('data-guest-accent', '');
    await expect(page.locator('html')).toHaveAttribute('data-guest-font', 'serif');
    await expect(page.getByRole('list', { name: 'Follow Rasoi House' }).getByRole('link')).toHaveCount(4);
    await page.waitForLoadState('networkidle');
    await expectNoA11yViolations(page);
    if (host === 'guest') await shot(page, 'rasoi-tracker-phone-light');
    await open(page, privacy(host, rasoi.slug));
    await expect(page.locator('html')).toHaveAttribute('data-guest-accent', '');
    await expect(page.getByRole('heading', { level: 1 })).toHaveCSS('font-family', /Fraunces Variable/);
    if (host === 'guest') await shot(page, 'rasoi-privacy-phone-light');
    await page.context().close();
  }
});

test('a business that never set Guest pages up gets nothing new', async ({ browser, request }) => {
  const html = await ssr(request, online('guest', plain.slug));
  const root = html.match(/<html[^>]*>/)?.[0] ?? '';
  expect(root).not.toMatch(/data-guest-/);
  expect(html).not.toContain('<picture>');
  expect(html).not.toMatch(/rel="preload" as="font"/);
  const page = await guestPage(browser);
  await open(page, online('guest', plain.slug));
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('button', { name: /^About / })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Announcement' })).toHaveCount(0);
  await expect(page.locator('#rec-title')).toHaveText('Recommended for you');
  await page.context().close();
});

test('layout shift stays under 0.02 with a cover and a web font', async ({ browser }) => {
  for (const seed of [rasoi, saffron]) {
    const page = await guestPage(browser);
    await page.addInitScript(() => {
      (window as unknown as { __cls: number }).__cls = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) {
          if (!e.hadRecentInput) (window as unknown as { __cls: number }).__cls += e.value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await open(page, online('guest', seed.slug));
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);
    const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
    console.log(`CLS ${seed.slug}: ${cls.toFixed(4)}`);
    expect(cls).toBeLessThan(0.02);
    await page.context().close();
  }
});

test('review screenshots: phone and desktop, light and dark, themed and default', async ({ browser }) => {
  test.skip(!SHOTS, 'GC2_SHOTS not set');
  test.setTimeout(300_000);
  const cases: [string, StoreSeed, 'online' | 'table'][] = [
    ['rasoi-online', rasoi, 'online'],
    ['rasoi-table', rasoi, 'table'],
    ['saffron-online', saffron, 'online'],
    ['saffron-table', saffron, 'table'],
    ['kokum-online', kokum, 'online'],
    ['default-online', plain, 'online'],
    ['default-table', plain, 'table'],
  ];
  for (const [name, seed, kind] of cases) {
    for (const [device, ctx] of [
      ['phone', PHONE],
      ['desktop', DESKTOP],
    ] as const) {
      for (const scheme of ['light', 'dark'] as const) {
        const page = await guestPage(browser, { ...ctx, colorScheme: scheme });
        await open(page, kind === 'online' ? online('guest', seed.slug) : table('guest', seed.slug, tableAt(seed).tableNumber));
        await shot(page, `${name}-${device}-${scheme}`);
        await page.context().close();
      }
    }
  }
});
