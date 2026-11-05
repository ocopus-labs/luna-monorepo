import { mkdirSync } from 'node:fs';
import { test, type Page } from '@playwright/test';
import { apiSession, consent } from '../e2e/catalog-fixtures';
import { PASSWORD, createVerifiedUser, grantFeatures, passConsent, settle } from '../e2e/support';

/**
 * RX-71 design-review screenshots of the starter item library: onboarding's
 * catalog step on the library, the Products › Add from starter library
 * picker, the price grid, and the result (the done state and Products with
 * "Needs a price"), at 1280 × 800 and an 800 × 1280 tablet, light and dark,
 * into tmp-inv/rx71/. Seeds its own grocery owner (pos_test API).
 *
 *   E2E_BASE_URL=http://localhost:5363 E2E_API_URL=http://localhost:3363 \
 *   pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts starter-library.shots
 */

const OUT = process.env.RX71_SHOTS ?? 'D:/ocopus/tmp-inv/rx71';
const SIZES = [
  { name: '1280', width: 1280, height: 800 },
  { name: 'tablet', width: 800, height: 1280 },
] as const;
const SCHEMES = ['light', 'dark'] as const;

async function signInSteady(page: Page, email: string): Promise<void> {
  const base = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
  const res = await page.request.post(`${base}/api/auth/sign-in/email`, {
    data: { email, password: PASSWORD },
    headers: { origin: base },
  });
  if (!res.ok()) throw new Error(`sign-in: ${res.status()}`);
}

async function shoot(page: Page, step: string, opts: { fullPage?: boolean } = {}) {
  for (const size of SIZES) {
    await page.setViewportSize({ width: size.width, height: size.height });
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate(
        (dark) => document.documentElement.classList.toggle('dark', dark),
        scheme === 'dark',
      );
      await page.waitForTimeout(300);
      await page.screenshot({
        path: `${OUT}/${step}-${size.name}-${scheme}.png`,
        fullPage: opts.fullPage ?? false,
      });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
}

async function typePrices(page: Page, prices: readonly string[]) {
  const fields = page.getByRole('textbox', { name: /^Price of / });
  for (const [i, price] of prices.entries()) await fields.nth(i).fill(price);
}

test('RX-71 starter library', async ({ page }) => {
  test.setTimeout(900_000);
  page.setDefaultTimeout(45_000);
  page.on('pageerror', (e) =>
    process.stdout.write(`pageerror: ${e.message}
${e.stack}
`),
  );
  page.on(
    'console',
    (m) =>
      m.type() === 'error' &&
      process.stdout.write(`console: ${m.text()}
`),
  );
  mkdirSync(OUT, { recursive: true });
  const user = await createVerifiedUser('rx71-shots');
  const call = await apiSession(user.email);
  await consent(call);
  const created = await call<{ business?: { id: string; slug: string; type: string } }>(
    'POST',
    '/api/v1/business',
    {
      name: 'Sai Kirana Stores',
      type: 'retail',
      subType: 'grocery',
      address: { country: 'IN', city: 'Pune', state: 'MH' },
      contact: { phone: '+919800000000' },
      settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
    },
  );
  const biz =
    created.business ?? (created as unknown as { id: string; slug: string; type: string });
  await grantFeatures(biz.id, ['menu', 'inventory']);
  const base = `/${biz.type}/${biz.slug}`;

  await signInSteady(page, user.email);
  await passConsent(page);

  // 1. Onboarding › catalog step, on the starter library.
  await page.goto(`/business/setup?resume=${biz.id}`);
  await page.waitForLoadState('networkidle');
  await settle(page);
  for (let i = 0; i < 3; i++) {
    const title = ((await page.locator('#step-title').textContent()) ?? '').trim();
    if (/menu|catalog|products/i.test(title)) break;
    await page.getByRole('button', { name: /Save and continue/ }).click();
    await page.waitForFunction(
      (t) => (document.querySelector('#step-title')?.textContent ?? '').trim() !== t,
      title,
    );
  }
  await page.getByRole('checkbox', { name: /^Select all in Atta, rice and dal/ }).waitFor();
  await shoot(page, '1-onboarding-library');

  await page.getByRole('checkbox', { name: /^Select all in Atta, rice and dal/ }).click();
  await page.getByRole('checkbox', { name: /^Select all in Oil and ghee/ }).click();
  await page.getByRole('button', { name: /^Dairy and eggs \d+/ }).click();
  await page.getByRole('checkbox', { name: /^Select all in Dairy and eggs/ }).click();
  await page.getByRole('button', { name: /^All \d+/ }).click();
  await shoot(page, '1b-onboarding-picked');

  await page.getByRole('button', { name: 'Set prices' }).click();
  await page.getByRole('heading', { name: 'Prices' }).waitFor();
  await typePrices(page, ['310', '600', '62', '60', '75', '540', '410', '58']);
  await shoot(page, '2-onboarding-prices');

  await page.getByRole('button', { name: /^Add \d+ items?$/ }).click();
  await page.getByText('Added to your catalog').waitFor({ timeout: 60_000 });
  await shoot(page, '3-onboarding-result');

  // 2. Products › Add from starter library (another pack: clothing).
  await page.goto(`${base}/menu/items`);
  await page.waitForLoadState('networkidle');
  await settle(page);
  await page.getByRole('link', { name: 'Add from starter library' }).click();
  await page.waitForURL(/menu\/items\/starter/);
  await page
    .getByRole('checkbox', { name: /^Select all in / })
    .first()
    .waitFor();
  await shoot(page, '4-products-picker');

  await page.getByRole('button', { name: 'Clothing and footwear' }).click();
  await page.getByRole('checkbox', { name: /^Select all in Men$/ }).click();
  await page.getByRole('button', { name: /^Footwear \d+/ }).click();
  await page.getByRole('checkbox', { name: /^Select all in Footwear/ }).click();
  await page.getByRole('button', { name: /^All \d+/ }).click();
  await shoot(page, '4b-products-picked-apparel');

  await page.getByRole('button', { name: 'Set prices' }).click();
  await page.getByRole('heading', { name: 'Prices' }).waitFor();
  await typePrices(page, ['399', '799', '1299', '999', '1599', '1499']);
  await shoot(page, '5-price-grid');
  await shoot(page, '5-price-grid-full', { fullPage: true });

  await page.getByRole('button', { name: /^Add \d+ items?$/ }).click();
  await page.getByText('Added to your catalog').waitFor({ timeout: 180_000 });
  await shoot(page, '6-result');

  await page.getByRole('link', { name: 'Show items that need a price' }).click();
  await page.waitForURL(/view=hidden/);
  await page.waitForLoadState('networkidle');
  await shoot(page, '7-products-needs-price');

  await page.goto(`${base}/menu/items`);
  await page.waitForLoadState('networkidle');
  await shoot(page, '8-products-list');
});
