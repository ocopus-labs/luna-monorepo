import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test, type Page } from '@playwright/test';
import { apiSession, consent } from '../e2e/catalog-fixtures';
import { PASSWORD, createVerifiedUser, grantFeatures, passConsent, settle } from '../e2e/support';

/**
 * Sign in through the same-origin auth route from the browser context (its
 * cookies are the page's). Sign-in itself isn't what these shots show, and
 * a cold dev server makes the form slow to hydrate.
 */
async function signInSteady(page: Page, email: string): Promise<void> {
  const base = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
  const res = await page.request.post(`${base}/api/auth/sign-in/email`, {
    data: { email, password: PASSWORD },
    headers: { origin: base },
  });
  if (!res.ok()) throw new Error(`sign-in: ${res.status()}`);
}

/**
 * RX-16 design-review screenshots of Settings › Import (Upload → Map
 * columns → Review → Import → Done) for a clothing store importing a
 * Vasy-style item sheet, at 1280 × 800 and a 768 × 1024 tablet, light and
 * dark, into tmp-inv/rx16/. Seeds its own retail owner (pos_test API).
 *
 *   E2E_BASE_URL=http://localhost:5351 E2E_API_URL=http://localhost:3351 \
 *   pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts import.shots
 */

// The API's XLSX writer (a dev-only script; the web app doesn't depend on it).
interface Sheet {
  addRow(row: unknown[]): unknown;
  mergeCells(range: string): void;
}
interface Workbook {
  addWorksheet(name: string): Sheet;
  xlsx: { writeBuffer(): Promise<ArrayBuffer> };
}
const ExcelJS = createRequire(new URL('../../../api/package.json', import.meta.url))(
  'exceljs',
) as { Workbook: new () => Workbook };

const OUT = process.env.RX16_SHOTS ?? 'D:/ocopus/tmp-inv/rx16';
const SIZES = [
  { name: '1280', width: 1280, height: 800 },
  { name: 'tablet', width: 768, height: 1024 },
] as const;
const SCHEMES = ['light', 'dark'] as const;

function ean13(body: string): string {
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return body + String((10 - (sum % 10)) % 10);
}

const NAMES = ['Denim jacket', 'Oxford shirt', 'Linen kurta', 'Chino trousers', 'Polo tee', 'Hoodie', 'Cargo shorts', 'Henley tee'];
const GROUPS = ['Jackets', 'Shirts', 'Ethnic', 'Trousers', 'T-shirts', 'Winterwear', 'Shorts', 'T-shirts'];
const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2 });

/** One Vasy row; rows 7, 30 and 55 carry a problem to fix. */
function itemRow(n: number, c: { s: number; colour: string; size: string }): (string | number)[] {
  const price = 799 + (c.s % 8) * 200;
  const good = ean13(`89012${String(n).padStart(7, '0')}`);
  const barcode = n === 7 ? good.slice(0, 12) + String((Number(good[12]) + 1) % 10) : good;
  const rate = n === 30 ? money(price + 900) : money(price);
  return [
    `TZ-${c.s}`,
    `${NAMES[c.s % 8]} ${c.s + 1}`,
    GROUPS[c.s % 8] ?? '',
    n === 55 ? '' : c.size,
    c.colour,
    `TZ${c.s}-${c.colour.slice(0, 3).toUpperCase()}-${c.size}`,
    barcode,
    rate,
    `₹ ${(price + 200).toLocaleString('en-IN')}`,
    '6205',
    // GST 2.0: apparel's configured rate is 5% (the ₹2,500 slab lifts a
    // dearer piece to 18% at the till); 12% was retired on 22 Sep 2025.
    '5%',
  ];
}

/** 100 styles × 12 variants of a Vasy item list, with a few rows to fix. */
async function vasyItems(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Item List');
  ws.addRow(['Trendz Fashions Pvt Ltd']);
  ws.mergeCells('A1:K1');
  ws.addRow(['Item list as on 31-10-2026 · Andheri']);
  ws.addRow([]);
  ws.addRow(['Design No', 'Item Name', 'Group', 'Size', 'Color', 'Item Code', 'Barcode', 'Sale Rate', 'MRP', 'HSN Code', 'GST %']);
  const combos = Array.from({ length: 100 }, (_, s) => s).flatMap((s) =>
    ['Indigo', 'Black'].flatMap((colour) =>
      ['S', 'M', 'L', 'XL', 'XXL', '3XL'].map((size) => ({ s, colour, size })),
    ),
  );
  combos.forEach((c, n) => ws.addRow(itemRow(n, c)));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Pick the file, again while the page is still hydrating (a cold dev server). */
async function chooseFile(page: Page, buffer: Buffer): Promise<void> {
  const picked = page.getByText(/Trendz item list\.xlsx/).first();
  for (let attempt = 0; attempt < 12; attempt++) {
    await page.locator('input[type=file]').setInputFiles({
      name: 'Trendz item list.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer,
    });
    if (await picked.waitFor({ timeout: 10_000 }).then(() => true, () => false)) return;
  }
  throw new Error('the file input never took the file');
}

async function shoot(page: Page, step: string) {
  for (const size of SIZES) {
    await page.setViewportSize({ width: size.width, height: size.height });
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      // The app picks its theme once at boot (app.html): set it for this shot.
      await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), scheme === 'dark');
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${OUT}/${step}-${size.name}-${scheme}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
}

test('RX-16 import wizard', async ({ page }) => {
  test.setTimeout(900_000);
  mkdirSync(OUT, { recursive: true });
  const user = await createVerifiedUser('rx16-shots');
  const call = await apiSession(user.email);
  await consent(call);
  const created = await call<{ business?: { id: string; slug: string; type: string } }>('POST', '/api/v1/business', {
    name: 'Trendz Andheri',
    type: 'retail',
    address: { country: 'IN', city: 'Mumbai', state: 'MH' },
    contact: { phone: '+919800000000' },
    settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
  });
  const biz = created.business ?? (created as unknown as { id: string; slug: string; type: string });
  await grantFeatures(biz.id, ['menu', 'inventory', 'customers', 'accounting-ledgers']);
  const base = `/${biz.type}/${biz.slug}`;
  const file = await vasyItems();

  await signInSteady(page, user.email);
  await passConsent(page);
  await page.goto(`${base}/menu/items`);
  await page.waitForLoadState('networkidle');
  await settle(page);
  await page.getByRole('link', { name: 'Import' }).first().click();
  await page.waitForURL(/settings\/import/);
  await page.waitForLoadState('networkidle');
  await shoot(page, '1-upload');

  await chooseFile(page, file);
  await shoot(page, '1b-upload-file');

  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('heading', { name: 'Match the columns' }).waitFor();
  await shoot(page, '2-map');

  await page.getByRole('button', { name: 'Check the file' }).click();
  await page.getByRole('heading', { name: 'Rows' }).waitFor({ timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  await shoot(page, '3-review');
  // What a person sees scrolled to the end (a viewport shot, not stitched).
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/3-review-1280-light-scrolled.png` });
  await page.evaluate(() => window.scrollTo(0, 0));

  // Slow the batches down so the progress step can be photographed.
  await page.route('**/imports/apply', async (route) => {
    await new Promise((r) => setTimeout(r, 2500));
    await route.continue();
  });
  const t0 = Date.now();
  await page.getByRole('button', { name: /^Import [\d,]+ rows$/ }).click();
  await page.getByRole('heading', { name: 'Importing' }).waitFor();
  await page.waitForTimeout(3500);
  await shoot(page, '4-importing');
  await page.getByRole('heading', { name: 'Import finished' }).waitFor({ timeout: 180_000 });
  process.stdout.write(`RX-16 web import of 1,200 rows (with 2.5 s added per batch): ${Date.now() - t0} ms\n`);
  await page.unroute('**/imports/apply');
  await shoot(page, '5-done');
});
