import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { seedTradingDay } from '../e2e/analytics-fixtures';
import type { Owner } from '../e2e/catalog-fixtures';
import { restaurantOwner, seedOrdersScenario, type OrdersScenario } from '../e2e/orders-fixtures';
import { qrSimpleStore, type QrSimpleSeed } from '../e2e/qr-simple-fixtures';
import { routeFood, tableAt } from '../e2e/store-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';
import { seedTablesScenario, tablesOwner } from '../e2e/tables-fixtures';

/**
 * Visual QA for the Luna palette (docs/frontend/design/theme-options.md):
 * the main surfaces at 1440 and 390, light and dark, in the default palette.
 * `LUNA_BEFORE=1` writes a reduced set into `before/` instead, for the
 * before/after pairs (run it against a build of the previous default).
 *
 *   E2E_BASE_URL=http://localhost:5231 E2E_API_URL=http://localhost:3061 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts \
 *     tests/screens/theme-luna.shots.ts
 */

const BEFORE = !!process.env.LUNA_BEFORE;
const ROOT = fileURLToPath(
  new URL(
    `../../../../docs/frontend/design/screens/theme-luna/${BEFORE ? 'before/' : ''}`,
    import.meta.url,
  ),
);
const SIZES = [
  [1440, 900],
  [390, 844],
] as const;
const THEMES = ['light', 'dark'] as const;
const ONLY = process.env.SHOTS?.split(',');

type Host = 'ana' | 'ord' | 'tab';
interface Ctx {
  hosts: Record<Host, Owner>;
  orders: OrdersScenario;
  store: QrSimpleSeed;
}
interface Shot {
  name: string;
  /** `null` host: a signed-out page. `store`: the guest storefront. */
  host: Host | null | 'store';
  path: (c: Ctx) => string;
  act?: (p: Page, width: number) => Promise<void>;
  full?: boolean;
  before?: boolean;
}

const tile = (p: Page, name: string) =>
  p.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();
const phone = (w: number) => w < 768;

async function buildTicket(p: Page, w: number) {
  await tile(p, 'Masala chai').click();
  await tile(p, 'Masala chai').click();
  await tile(p, 'Paneer tikka').click();
  await tile(p, 'Lime soda').click();
  if (phone(w)) {
    await p.getByRole('button', { name: /view order/ }).click();
    await p.getByRole('dialog', { name: 'Order' }).waitFor();
  }
  await p.locator('[data-quote-total]').filter({ visible: true }).first().waitFor();
}

const SHOTS: Shot[] = [
  { name: '01-sign-in', host: null, path: () => '/login', before: true },
  {
    name: '02-dashboard',
    host: 'ana',
    path: (c) => `${c.hosts.ana.business.base}/dashboard`,
    full: true,
    before: true,
    act: async (p) => {
      await p.locator('[data-home]').waitFor();
      await p
        .locator('[data-comparison-bars], [data-first-day]')
        .first()
        .waitFor({ timeout: 15_000 })
        .catch(() => {});
      await p.waitForTimeout(900);
    },
  },
  {
    name: '03-pos-menu-bill',
    host: 'ord',
    path: (c) => `${c.hosts.ord.business.base}/pos`,
    before: true,
    act: buildTicket,
  },
  {
    name: '04-pos-payment',
    host: 'ord',
    path: (c) => `${c.hosts.ord.business.base}/pos`,
    before: true,
    act: async (p, w) => {
      await buildTicket(p, w);
      const order = p.getByRole('region', { name: /New order/ }).filter({ visible: true });
      await order.getByRole('button', { name: /^Order type/ }).click();
      await p.getByRole('menuitem', { name: 'Takeaway' }).click();
      const scope = phone(w)
        ? p.getByRole('dialog', { name: 'Order' })
        : p.getByRole('complementary', { name: 'Order' });
      await scope.getByRole('button', { name: /^Charge/ }).click();
      const pay = p.getByRole('region', { name: 'Take payment' }).filter({ visible: true });
      await pay.waitFor();
      await pay.getByRole('radio', { name: 'UPI' }).click();
      await p.waitForTimeout(600);
    },
  },
  {
    name: '05-orders-open',
    host: 'ord',
    path: (c) => `${c.hosts.ord.business.base}/orders/pending`,
  },
  {
    name: '06-kds',
    host: 'ord',
    path: (c) => `${c.hosts.ord.business.base}/kitchen-display/orders`,
  },
  {
    name: '07-tables-floor',
    host: 'tab',
    path: (c) => `${c.hosts.tab.business.base}/tables/layout`,
    before: true,
  },
  {
    name: '08-settings-appearance',
    host: 'ord',
    path: (c) => `${c.hosts.ord.business.base}/settings/appearance`,
    before: true,
  },
  {
    name: '09-dialog-refund',
    host: 'ord',
    path: (c) => `${c.hosts.ord.business.base}/orders/${c.orders.completed.id}`,
    act: async (p) => {
      await p.getByRole('button', { name: /^More for the Cash payment/ }).click();
      await p.getByRole('menuitem', { name: 'Refund' }).click();
      await p.getByRole('dialog').waitFor();
      await p.waitForTimeout(400);
    },
  },
  {
    name: '10-drawer-take-payment',
    host: 'ord',
    path: (c) => `${c.hosts.ord.business.base}/orders/${c.orders.takeaway.id}?pay=1`,
    act: async (p) => {
      await p.getByRole('dialog').waitFor();
      await p.waitForTimeout(400);
    },
  },
  {
    name: '11-table-order-history',
    host: 'ord',
    path: (c) => `${c.hosts.ord.business.base}/orders/history`,
  },
  {
    name: '12-charts-reports',
    host: 'ana',
    path: (c) => `${c.hosts.ana.business.base}/dashboard/reports`,
    full: true,
    act: async (p) => {
      await p.waitForTimeout(1200);
    },
  },
  {
    name: '13-storefront-qr-menu',
    host: 'store',
    path: (c) => `/order/${c.store.slug}/${tableAt(c.store).tableNumber}`,
  },
];

async function signedIn(
  browser: Browser,
  email: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'Asia/Kolkata' });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, email);
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);
  return { context, page };
}

test('theme luna screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  mkdirSync(ROOT, { recursive: true });
  if (!ONLY) for (const f of readdirSync(ROOT)) if (f.endsWith('.png')) rmSync(`${ROOT}${f}`);

  const ana = await restaurantOwner('luna-ana', 'Masala Junction');
  await seedTradingDay(ana);
  const ord = await restaurantOwner('luna-ord', 'Chai Point Indiranagar');
  const orders = await seedOrdersScenario(ord);
  const tab = await tablesOwner('luna-tab', 'Kulhad & Co');
  await seedTablesScenario(tab);
  const store = await qrSimpleStore('luna-qr', 'Apla Kitchen');
  const ctx: Ctx = { hosts: { ana, ord, tab }, orders, store };

  const pages = new Map<string, Page>();
  const pageFor = async (host: Shot['host']): Promise<Page> => {
    const key = host ?? 'anon';
    let page = pages.get(key);
    if (page) return page;
    if (host === null || host === 'store') {
      const context = await browser.newContext({
        reducedMotion: 'reduce',
        timezoneId: 'Asia/Kolkata',
      });
      page = await context.newPage();
      if (host === 'store') await routeFood(page);
    } else {
      page = (await signedIn(browser, ctx.hosts[host].email)).page;
    }
    pages.set(key, page);
    return page;
  };

  for (const shot of SHOTS) {
    if (BEFORE && !shot.before) continue;
    if (ONLY && !ONLY.some((n) => shot.name.startsWith(n))) continue;
    const page = await pageFor(shot.host);
    for (const [width, height] of SIZES) {
      for (const theme of THEMES) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: theme });
        for (let attempt = 0; ; attempt++) {
          try {
            // The till keeps its ticket on the device: start each shot empty.
            if (shot.path(ctx).endsWith('/pos') && page.url().startsWith('http')) {
              await page.evaluate(async () => {
                localStorage.clear();
                sessionStorage.clear();
                for (const db of await indexedDB.databases())
                  if (db.name) indexedDB.deleteDatabase(db.name);
              });
            }
            await page.goto(shot.path(ctx));
            await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
            await settle(page);
            await shot.act?.(page, width);
            break;
          } catch (error) {
            if (attempt >= 1)
              throw new Error(`${shot.name} @ ${width} ${theme}: ${String(error)}`, {
                cause: error,
              });
            await page.keyboard.press('Escape').catch(() => {});
            await page.waitForTimeout(3000);
          }
        }
        await page.waitForTimeout(500);
        await page.screenshot({
          path: `${ROOT}${shot.name}-${width}-${theme}.png`,
          fullPage: !!shot.full,
        });
        await page.keyboard.press('Escape').catch(() => {});
      }
    }
  }
});
