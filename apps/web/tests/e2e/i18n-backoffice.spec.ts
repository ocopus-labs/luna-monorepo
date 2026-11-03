import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { member, owner, seedMenu, type Owner, type SeededMenu } from './catalog-fixtures';
import { API_URL, BASE_URL, PASSWORD, settle } from './support';

// i18n PR 5 (i18n-plan §8): the back office in Hindi and Marathi.
//
// 1. The owner picks हिन्दी, then मराठी, in Account › Language (saved to the
//    account) and walks the back office: dashboard, finance (cash drawer,
//    expenses, payments), inventory, customers, team, settings and the menu.
//    Each page's heading is in that language, nothing renders a raw message
//    key, and the visible English left on the page (data aside) stays under
//    a small budget. Screenshots go to `I18N5_SHOTS`.
// 2. The business default language: the owner sets Settings › General ›
//    Staff language to मराठी; a staff member who never chose a language signs
//    in and gets the app in Marathi, and still sees no money totals.

test.describe.configure({ mode: 'serial' });

type Locale = 'hi' | 'mr';
const catalogue = (locale: 'en' | Locale): Record<string, unknown> =>
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../../../../packages/i18n/messages/${locale}.json`, import.meta.url)),
      'utf8',
    ),
  ) as Record<string, unknown>;
const CATALOGUES = { en: catalogue('en'), hi: catalogue('hi'), mr: catalogue('mr') };
/** The message in any of the three languages (the owner's language varies by test order). */
function anyLang(key: string, prefix = false): RegExp {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^(${(['en', 'hi', 'mr'] as const).map((l) => esc(t(l, key))).join('|')})${prefix ? '' : '$'}`);
}
function t(locale: 'en' | Locale, key: string): string {
  const text = CATALOGUES[locale][key];
  if (typeof text !== 'string') throw new Error(`no plain message ${key} in ${locale}`);
  return text;
}

const SHOTS =
  process.env.I18N5_SHOTS ??
  fileURLToPath(new URL('../../../../../../../../tmp-inv/i18n5-shots/', import.meta.url));
const RAW_KEY = /\b(?:dash|finance|billing|inv|cust|loyalty|coupons|campaigns|privacy|team|settings|catalog|onboarding|section|account|ui)_[a-z0-9]+_[a-z0-9_]+\b/;
const DEVANAGARI = /[ऀ-ॿ]/;

/** The back-office pages walked in each language (tenant-relative paths). */
const PAGES = [
  { name: 'dashboard', path: '/dashboard' },
  { name: 'cash-drawer', path: '/cash-drawer' },
  { name: 'expenses', path: '/expenses' },
  { name: 'payments', path: '/payments' },
  { name: 'inventory', path: '/inventory' },
  { name: 'customers', path: '/customers' },
  // UI-4e: the customer side and the assistant.
  { name: 'loyalty', path: '/loyalty' },
  { name: 'coupons', path: '/coupons' },
  { name: 'campaigns', path: '/campaigns' },
  { name: 'reviews', path: '/reviews' },
  { name: 'privacy-requests', path: '/settings/privacy-requests' },
  { name: 'assistant', path: '/assistant' },
  { name: 'team', path: '/team' },
  { name: 'settings', path: '/settings' },
  { name: 'menu', path: '/menu' },
] as const;

// Words that are data or read the same in every language (test fixtures,
// brand, acronyms); anything else in Latin script counts as English left.
const ALLOWED = new Set(
  [
    'QA', 'E2E', 'Bhasha', 'Cafe', 'Luna', 'Ocopus', 'Labs', 'GST', 'GSTIN', 'HSN', 'SAC', 'UPI',
    'POS', 'KOT', 'KDS', 'PIN', 'OTP', 'QR', 'CSV', 'PDF', 'ID', 'INR', 'IST', 'AM', 'PM', 'am', 'pm',
    'Razorpay', 'Stripe', 'Swiggy', 'Zomato', 'WhatsApp', 'Google', 'Android', 'Windows', 'English',
    'Paneer', 'Tikka', 'Masala', 'Chai', 'Naan', 'Garlic', 'Lassi', 'Samosa', 'Veg', 'Thali',
    'owner', 'staff', 'example', 'test', 'com', 'in', 'qa',
    // File formats and the API acronym read as they are.
    'API', 'PNG', 'JPG', 'JPEG', 'WebP', 'SVG',
  ].map((w) => w.toLowerCase()),
);

async function englishLeft(page: Page, extra: readonly string[]): Promise<string[]> {
  const text = await page.locator('main').first().innerText().catch(() => '');
  const allowed = new Set([...ALLOWED, ...extra.flatMap((s) => s.toLowerCase().split(/\W+/))]);
  return [
    ...new Set(
      (text.match(/[A-Za-z][A-Za-z'’-]{2,}/g) ?? []).filter(
        (w) => !allowed.has(w.toLowerCase()) && !/@|\d/.test(w),
      ),
    ),
  ];
}

let host: Owner;
let menu: SeededMenu;
let hostCookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];
const report: Record<string, Record<string, string[]>> = {};

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  host = await owner('i18n-bo', 'QA Bhasha Cafe');
  menu = await seedMenu(host);
  const context = await browser.newContext();
  const res = await context.request.post(`${API_URL}/api/auth/sign-in/email`, {
    data: { email: host.email, password: PASSWORD },
    headers: { origin: BASE_URL },
  });
  expect(res.ok()).toBe(true);
  hostCookies = await context.cookies();
  await context.close();
  mkdirSync(SHOTS, { recursive: true });
});

test.afterAll(() => {
  writeFileSync(`${SHOTS}/english-left.json`, JSON.stringify(report, null, 2));
});

async function signedIn(browser: Browser, cookies = hostCookies): Promise<BrowserContext> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  await context.addCookies(cookies);
  return context;
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await settle(page);
}

async function savedLanguage(page: Page): Promise<string | null> {
  const res = await page.request.get(`${API_URL}/api/v1/users/me/preferences`);
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as { preferences?: { language?: string | null } };
  return body.preferences?.language ?? null;
}

/** Account › Language, as a person does it. */
async function chooseAccountLanguage(page: Page, current: 'en' | Locale, optionName: RegExp) {
  await open(page, '/dashboard/settings#language');
  await page.getByLabel(t(current, 'account_language_label')).click();
  await page.getByRole('option', { name: optionName }).click();
}

for (const [locale, optionName, tag, previous] of [
  ['hi', /^हिन्दी/, 'hi-IN', 'en'],
  ['mr', /^मराठी/, 'mr-IN', 'hi'],
] as const) {
  test(`owner switches to ${locale} and walks the back office`, async ({ browser }) => {
    test.setTimeout(300_000);
    const context = await signedIn(browser);
    const page = await context.newPage();
    await chooseAccountLanguage(page, previous, optionName);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect.poll(() => savedLanguage(page)).toBe(tag);

    report[locale] = {};
    for (const p of PAGES) {
      await open(page, `${host.business.base}${p.path}`);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      // Headings can be data (the dashboard's is the business name): the
      // page's own words must be in the language.
      await expect(page.locator('main').first()).toBeVisible();
      await expect(page.locator('main').first()).toContainText(DEVANAGARI);
      const body = await page.locator('body').innerText();
      expect(body, `${p.name}: raw message key`).not.toMatch(RAW_KEY);
      const left = await englishLeft(page, [
        host.business.name,
        host.name,
        // The owner's menu is data: names stay as typed.
        ...menu.categories.map((c) => c.name),
        ...menu.items.map((i) => i.name),
        'Extra butter',
      ]);
      report[locale][p.name] = left;
      expect(left.length, `${p.name} (${locale}) English left: ${left.join(', ')}`).toBeLessThanOrEqual(8);
      await page.screenshot({ path: `${SHOTS}/${locale}-${p.name}.png`, fullPage: true });
    }
    await context.close();
  });
}

test('the business default language applies to a staff member with no language of their own', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  // The owner sets Settings › General › Staff language to Marathi (UI).
  const context = await signedIn(browser);
  const page = await context.newPage();
  await open(page, `${host.business.base}/settings`);
  // The Select is named by its label plus its value ("Staff language English").
  const field = page.getByRole('button', { name: anyLang('settings_general_language_label', true) });
  await field.click();
  await page.getByRole('option', { name: /^मराठी/ }).click();
  await page.getByRole('button', { name: anyLang('settings_save_changes') }).first().click();
  await expect
    .poll(async () => {
      const res = await page.request.get(`${API_URL}/api/v1/business/slug/${host.business.slug}/context`);
      const body = (await res.json()) as { business?: { settings?: { language?: string } } };
      return body.business?.settings?.language ?? null;
    })
    .toBe('mr');
  await context.close();

  // A staff member who never picked a language.
  const staff = await member(host, 'i18n-bo-staff', 'staff');
  const staffContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const res = await staffContext.request.post(`${API_URL}/api/auth/sign-in/email`, {
    data: { email: staff.email, password: PASSWORD },
    headers: { origin: BASE_URL },
  });
  expect(res.ok()).toBe(true);
  const staffPage = await staffContext.newPage();
  await expect.poll(() => savedLanguage(staffPage)).toBeNull();

  await open(staffPage, `${host.business.base}/dashboard`);
  await expect(staffPage.locator('html')).toHaveAttribute('lang', 'mr');
  const nav = staffPage.getByRole('navigation', { name: t('mr', 'shell_nav_main') });
  await expect(nav).toBeVisible();
  await expect(nav).toHaveText(DEVANAGARI);
  // STAFF never sees money totals (copy changed, rule unchanged).
  const main = await staffPage.locator('main').first().innerText();
  expect(main).not.toMatch(/₹\s?[\d,]+/);
  await staffPage.screenshot({ path: `${SHOTS}/mr-staff-dashboard.png`, fullPage: true });

  // The account screen too (no business in the URL): the last business's default.
  await open(staffPage, '/dashboard');
  await expect(staffPage.locator('html')).toHaveAttribute('lang', 'mr');
  // And after a reload the first paint is already Marathi.
  // (the document's own response; a bare request trips Node's header limit).
  const doc = await staffPage.goto(`${host.business.base}/dashboard`);
  expect(await doc!.text()).toContain('<html lang="mr"');
  await staffContext.close();
});
