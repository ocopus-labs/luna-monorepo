import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { owner, type Owner } from './catalog-fixtures';
import { enableKitchen, upgradeToPro } from './orders-fixtures';
import { seedPosMenu, seedTables } from './pos-fixtures';
import { BASE_URL, PASSWORD, settle } from './support';

// i18n PR 2 (i18n-plan §8): staff operations in Hindi and Marathi.
//
// 1. Per locale (hi, mr), against the real API on pos_test: a takeaway paid
//    by a cash + UPI split, a dine-in sent to the kitchen on a table, the
//    table moved, the KDS stepping its item forward, payment from Open
//    orders and a cash refund on the order. Controls are found by their
//    words in that language (read from the catalogue), so a control still
//    in English fails the test.
// 2. The tablet layout (800 × 1280, the TB-X306X) in hi and mr: POS, the
//    payment sheet, KDS, tables, orders, the order page and captain. No
//    horizontal page overflow and no clipped text; screenshots go to
//    `I18N_SHOTS_DIR` (default tmp-inv/i18n2-shots).
// 3. With `E2E_PSEUDO=1` (a `vite dev` started with `I18N_PSEUDO=1`): the
//    en-XA overflow smoke on POS, KDS and tables at 1280 × 800 and 360 × 740.

test.describe.configure({ mode: 'serial' });

type Locale = 'en' | 'hi' | 'mr';
const catalogue = (locale: Locale): Record<string, unknown> =>
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../../../../packages/i18n/messages/${locale}.json`, import.meta.url)),
      'utf8',
    ),
  ) as Record<string, unknown>;
const CATALOGUES: Record<Locale, Record<string, unknown>> = {
  en: catalogue('en'),
  hi: catalogue('hi'),
  mr: catalogue('mr'),
};

/** A plain message in `locale`, with its `{params}` filled in. */
function t(locale: Locale, key: string, params: Record<string, string | number> = {}): string {
  const text = CATALOGUES[locale][key];
  if (typeof text !== 'string') throw new Error(`no plain message ${key} in ${locale}`);
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A message as a pattern: every `{param}` matches anything. */
function rx(locale: Locale, key: string, anchored = true): RegExp {
  const text = t(locale, key);
  const body = text
    .split(/\{\w+\}/)
    .map(escape)
    .join('.*?');
  return new RegExp(anchored ? `^${body}` : body);
}

const SHOTS = process.env.I18N_SHOTS_DIR
  ? process.env.I18N_SHOTS_DIR
  : fileURLToPath(new URL('../../../../../../../../tmp-inv/i18n2-shots/', import.meta.url));

// One business per language, so each run has its own free tables.
const hosts = {} as Record<'hi' | 'mr', Owner>;
const cookieJar = {} as Record<'hi' | 'mr', Awaited<ReturnType<BrowserContext['cookies']>>>;
let host: Owner;
let cookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  for (const L of ['hi', 'mr'] as const) {
    const o = await owner(`i18n-staff-${L}`, `QA Bhasha Cafe ${L}`);
    // The KDS is a Pro feature.
    await upgradeToPro(o);
    await enableKitchen(o);
    await seedPosMenu(o);
    await seedTables(o);
    // Sign in once through the API (the sign-in screen may be in any
    // language, en-XA included); the owner already consented. Runs reuse it.
    const context = await browser.newContext();
    const res = await context.request.post(`${BASE_URL}/api/auth/sign-in/email`, {
      data: { email: o.email, password: PASSWORD },
      headers: { origin: BASE_URL },
    });
    expect(res.ok()).toBe(true);
    hosts[L] = o;
    cookieJar[L] = await context.cookies();
    await context.close();
  }
});

/** Work as the business made for `locale` ('en' uses the Hindi one). */
function useBusiness(locale: Locale) {
  const key = locale === 'mr' ? 'mr' : 'hi';
  host = hosts[key];
  cookies = cookieJar[key];
}

/** A signed-in context whose device language is `locale` (Account › This device). */
async function contextIn(
  browser: Browser,
  locale: Locale,
  viewport = { width: 1280, height: 800 },
): Promise<BrowserContext> {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
  await context.addCookies([
    ...cookies,
    { name: 'ocopus-locale', value: locale, url: BASE_URL },
  ]);
  await context.addInitScript((l) => {
    localStorage.setItem('ocopus:device-locale', l);
    window.print = () => {};
  }, locale);
  return context;
}

async function go(page: Page, path: string) {
  await page.goto(`${host.business.base}${path}`);
  await page.waitForLoadState('networkidle');
  await settle(page);
}

/** Text that overflows its own box with no ellipsis, and page-level horizontal overflow. */
async function clipped(page: Page): Promise<{ page: number; clipped: string[] }> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue;
      const ownText = Array.from(el.childNodes).some(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length > 1,
      );
      if (!ownText) continue;
      const style = getComputedStyle(el);
      // Screen-reader-only text (1 px boxes) is clipped on purpose.
      if (el.clientWidth <= 2 || el.clientHeight <= 2 || style.clipPath.includes('inset(50%)'))
        continue;
      const hides = ['hidden', 'clip'].includes(style.overflowX);
      if (!hides || style.textOverflow === 'ellipsis') continue;
      if (el.scrollWidth > el.clientWidth + 1) out.push((el.textContent ?? '').trim().slice(0, 60));
    }
    return {
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      clipped: out,
    };
  });
}

async function expectFits(page: Page, label: string) {
  const r = await clipped(page);
  expect(r.page, `${label}: page scrolls sideways`).toBeLessThanOrEqual(0);
  expect(r.clipped, `${label}: clipped text`).toEqual([]);
}

async function shot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

/** No message key leaked to the screen. */
async function expectNoRawKeys(page: Page) {
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(
    /\b(?:pos|pay|kds|tables|orders|captain|calls|offline|pwa|device|err|common)_[a-z0-9]+_[a-z0-9_]+\b/,
  );
}

for (const L of ['hi', 'mr'] as const) {
  test.describe(`staff operations in ${L}`, () => {
    test(`a full sale, kitchen, table move, payment and refund (${L})`, async ({ browser }) => {
      test.setTimeout(240_000);
      useBusiness(L);
      const context = await contextIn(browser, L);
      const page = await context.newPage();
      await go(page, '/pos');
      await expect(page.locator('html')).toHaveAttribute('lang', L);
      const order = page.getByRole('complementary', { name: t(L, 'pos_order_label') });
      await expect(page.getByRole('searchbox', { name: t(L, 'pos_search_label') })).toBeVisible();
      const tile = (name: string) =>
        page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();
      const payment = page.getByRole('region', { name: t(L, 'pay_title') });
      const paid = page.getByRole('region', { name: t(L, 'pos_success_region') });

      // Takeaway, split cash + UPI.
      await tile('Paneer tikka').click();
      await expect(order.locator('[data-quote-total]')).toBeVisible();
      await order.getByRole('button', { name: rx(L, 'pos_ticket_order_type') }).click();
      await page.getByRole('menuitem', { name: t(L, 'orders_type_takeaway') }).click();
      await order.getByRole('button', { name: rx(L, 'pos_ticket_charge') }).click();
      await expect(payment).toBeVisible();
      await payment.getByRole('radio', { name: t(L, 'pay_split') }).click();
      await payment
        .getByRole('radiogroup', { name: t(L, 'pay_part_method', { n: 2 }) })
        .getByRole('radio', { name: t(L, 'pos_tender_upi') })
        .click();
      await expect(payment.getByText(t(L, 'pay_left', { amount: '₹0.00' }))).toBeVisible();
      await payment.getByRole('button', { name: rx(L, 'pay_record_split') }).click();
      await expect(paid).toBeVisible();
      await expectNoRawKeys(page);
      await page.keyboard.press('Enter');

      // Dine-in: Send to kitchen asks for a table first.
      await tile('Paneer tikka').click();
      await expect(order.locator('[data-quote-total]')).toBeVisible();
      await order.getByRole('button', { name: rx(L, 'pos_ticket_order_type') }).click();
      await page.getByRole('menuitem', { name: t(L, 'orders_type_dine_in') }).click();
      await order.getByRole('button', { name: rx(L, 'pos_ticket_send_kitchen') }).click();
      const tables = page.getByRole('region', { name: t(L, 'pos_tables_title') });
      await expect(tables).toBeVisible();
      await tables.getByRole('button').filter({ hasText: 'T2' }).first().click();
      const created = page.waitForResponse(
        (r) => r.request().method() === 'POST' && /\/orders$/.test(new URL(r.url()).pathname),
      );
      await order.getByRole('button', { name: rx(L, 'pos_ticket_send_kitchen') }).click();
      const { order: dineIn } = (await (await created).json()) as {
        order: { id: string; orderNumber: string };
      };
      expect(dineIn.id).toBeTruthy();

      // Move it to another table from the order page.
      await go(page, `/orders/${dineIn.id}`);
      await page.getByRole('button', { name: t(L, 'common_more'), exact: true }).first().click();
      await page.getByRole('menuitem', { name: t(L, 'orders_more_move_table') }).click();
      const sheet = page.getByRole('dialog');
      await sheet
        .getByRole('group', { name: t(L, 'orders_move_free_tables') })
        .getByRole('button')
        .filter({ hasText: 'T1' })
        .first()
        .click();
      const moved = page.waitForResponse(
        (r) => r.request().method() === 'POST' && /\/(transfer|move)/.test(new URL(r.url()).pathname),
      );
      await sheet.getByRole('button', { name: rx(L, 'orders_move_to') }).click();
      expect((await moved).ok()).toBe(true);
      await expectNoRawKeys(page);

      // The kitchen steps the item forward (Queued → Preparing).
      await go(page, '/kitchen-display');
      const queued = new RegExp(`Paneer tikka.*${escape(t(L, 'orders_item_status_pending'))}$`);
      const item = page.getByRole('button', { name: queued }).first();
      await expect(item).toBeVisible({ timeout: 15_000 });
      const step = page.waitForResponse((r) => r.request().method() !== 'GET' && /\/items?\//.test(r.url()));
      await item.click();
      expect((await step).ok()).toBe(true);
      await expect(
        page
          .getByRole('button', {
            name: new RegExp(`Paneer tikka.*${escape(t(L, 'orders_status_preparing'))}$`),
          })
          .first(),
      ).toBeVisible();
      await expectNoRawKeys(page);

      // Pay it from Open orders on the till.
      await go(page, '/pos');
      await page.keyboard.press('F6');
      const open = page.getByRole('region', { name: t(L, 'pos_open_title') });
      await open
        .getByRole('list', { name: t(L, 'pos_open_unpaid_list') })
        .getByRole('listitem')
        .filter({ hasText: 'T1' })
        .getByRole('button', { name: t(L, 'pos_pay') })
        .click();
      await expect(payment).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(paid).toBeVisible();

      // Refund ₹20 in cash on the order page.
      await go(page, `/orders/${dineIn.id}`);
      await page
        .getByRole('button', { name: rx(L, 'orders_payment_more_for') })
        .first()
        .click();
      await page.getByRole('menuitem', { name: t(L, 'orders_refund') }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel(t(L, 'orders_refund_amount')).fill('20');
      await dialog.getByRole('button', { name: t(L, 'orders_refund_chip_overcharged') }).click();
      await dialog.getByRole('button', { name: t(L, 'orders_refund_review') }).click();
      await dialog
        .getByRole('button', { name: t(L, 'orders_refund_amount_button', { amount: '₹20.00' }) })
        .click();
      await expect(page.getByText(t(L, 'orders_refunded_cash', { amount: '₹20.00' })).first()).toBeVisible();
      await expectNoRawKeys(page);
      await context.close();
    });

    test(`tablet layout at 800 px in ${L}: no overflow, no clipped text`, async ({ browser }) => {
      test.setTimeout(240_000);
      useBusiness(L);
      const context = await contextIn(browser, L, { width: 800, height: 1280 });
      const page = await context.newPage();
      await go(page, '/pos');
      await expect(page.getByRole('searchbox', { name: t(L, 'pos_search_label') })).toBeVisible();
      await page.locator('[data-tile-button]').filter({ hasText: 'Paneer tikka' }).first().click();
      await page.locator('[data-tile-button]').filter({ hasText: 'Masala chai' }).first().click();
      await page.waitForTimeout(500);
      await expectFits(page, 'pos');
      await shot(page, `pos-800-${L}`);
      const charge = page.getByRole('button', { name: rx(L, 'pos_ticket_charge') }).first();
      if (await charge.isVisible()) {
        await charge.click();
        await expect(page.getByRole('region', { name: t(L, 'pay_title') })).toBeVisible();
        await expectFits(page, 'payment');
        await shot(page, `payment-800-${L}`);
        await page.keyboard.press('Escape');
      }
      for (const [path, name] of [
        ['/kitchen-display', 'kds'],
        ['/tables', 'tables'],
        ['/orders', 'orders'],
        ['/orders/history', 'orders-history'],
        ['/captain', 'captain'],
      ] as const) {
        await go(page, path);
        await page.waitForTimeout(500);
        await expectNoRawKeys(page);
        await expectFits(page, name);
        await shot(page, `${name}-800-${L}`);
      }
      await context.close();
    });
  });
}

test.describe('en-XA pseudo-locale overflow smoke', () => {
  test.skip(process.env.E2E_PSEUDO !== '1', 'needs a vite dev server started with I18N_PSEUDO=1');

  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 360, height: 740 },
  ]) {
    test(`POS, KDS and tables at ${viewport.width} × ${viewport.height}`, async ({ browser }) => {
      test.setTimeout(240_000);
      useBusiness('en');
      const context = await contextIn(browser, 'en', viewport);
      const page = await context.newPage();
      for (const [path, name] of [
        ['/pos', 'pos'],
        ['/kitchen-display', 'kds'],
        ['/tables', 'tables'],
      ] as const) {
        await go(page, path);
        // The pseudo text is in: every message reads "[… क्ष··]".
        await expect(page.locator('body')).toContainText('क्ष');
        if (name === 'pos') {
          const tile = page.locator('[data-tile-button]').filter({ hasText: 'Paneer tikka' }).first();
          if (await tile.isVisible()) await tile.click();
        }
        await page.waitForTimeout(500);
        await expectFits(page, `${name} ${viewport.width}`);
        await shot(page, `${name}-${viewport.width}-en-XA`);
      }
      await context.close();
    });
  }
});
