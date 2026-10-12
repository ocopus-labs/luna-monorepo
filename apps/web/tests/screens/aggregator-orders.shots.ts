import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import { registerForGst } from '../e2e/gst-fixtures';
import { enableKitchen, restaurantOwner, upgradeToPro } from '../e2e/orders-fixtures';
import { seedPosMenu } from '../e2e/pos-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of Swiggy & Zomato orders on the till
 * (restroiq-gaps-brief §3, AG-05; docs/frontend/design/screens/
 * aggregator-orders): the POS Online-app sheet, the bill panel in its 9(5)
 * state, the paid-to-the-app success, channel chips in Orders and on the
 * KDS, and Settings › Online apps. 768 and 1180 are touch (a coarse pointer:
 * dialogs are drawers), 1440 a mouse; light and dark. Every user and
 * business is a `qa.e2e+ag-…@example.test` one.
 *
 *   E2E_BASE_URL=http://localhost:5193 E2E_API_URL=http://localhost:3021 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts aggregator
 */

const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/aggregator-orders/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [768, 1180, 1440]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 768: 1024, 1180: 820, 1440: 900 };
const touch = (w: number) => w < 1440;

const tile = (p: Page, name: string) =>
  p.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();
const ticket = (p: Page) => p.getByRole('region', { name: /New order/ }).filter({ visible: true });

async function build(p: Page) {
  await tile(p, 'Paneer tikka').click();
  await tile(p, 'Paneer tikka').click();
  await tile(p, 'Masala chai').click();
  await p.locator('[data-quote-total]').filter({ visible: true }).first().waitFor();
}

let seq = 0;
async function openApp(p: Page, fill: boolean) {
  await build(p);
  await ticket(p).getByRole('button', { name: /^Order type/ }).click();
  await p.getByRole('menuitem', { name: /Online app/ }).click();
  const dialog = p.getByRole('dialog', { name: 'Online app order' });
  await dialog.waitFor();
  if (fill) {
    await dialog.getByRole('radio', { name: 'Swiggy' }).click();
    await dialog.getByLabel('App order ID').fill(`#58${String(++seq).padStart(3, '0')}`);
  }
  return dialog;
}

async function ringUp(p: Page) {
  const dialog = await openApp(p, true);
  await dialog.getByRole('button', { name: 'Ring it up' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await p.locator('[data-tax-95]').filter({ visible: true }).first().waitFor();
}

interface State {
  name: string;
  path: (o: Owner) => string;
  act?: (p: Page, w: number) => Promise<void>;
  /** Clears the till first (POS states). */
  pos?: boolean;
  fullPage?: boolean;
}

test('aggregator order screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  mkdirSync(OUT, { recursive: true });
  if (!process.env.SHOTS) {
    for (const f of readdirSync(OUT)) if (f.endsWith('.png')) rmSync(`${OUT}${f}`);
  }

  const main = await restaurantOwner('ag-owner', 'Spice Route Kitchen');
  const ids = await seedPosMenu(main);
  await registerForGst(main, 10);
  await upgradeToPro(main);
  await enableKitchen(main);
  const biz = `/api/v1/business/${main.business.id}`;
  await main.call('PUT', `${biz}/settings/aggregators`, {
    channels: [
      { channel: 'swiggy', enabled: true, operatorGstin: '29AABCB1234C1Z5', commissionPct: 22 },
      { channel: 'zomato', enabled: true, operatorGstin: null, commissionPct: 24.5 },
      { channel: 'other', enabled: true },
    ],
  });
  const line = (menuItemId: string, name: string, quantity: number, basePrice: number) => ({
    menuItemId,
    name,
    quantity,
    basePrice,
  });
  const appOrder = (channel: string, externalOrderId: string, items: unknown[]) =>
    main.call('POST', `${biz}/orders`, {
      orderType: 'delivery',
      orderSource: 'aggregator',
      channel,
      externalOrderId,
      items,
      idempotencyKey: `ag-shot-${channel}-${externalOrderId}`,
    });
  await appOrder('swiggy', '4521', [
    line(ids.paneer, 'Paneer tikka', 2, 260),
    line(ids.chai, 'Masala chai', 2, 40),
  ]);
  await appOrder('zomato', '7781302', [line(ids.paneer, 'Paneer tikka', 1, 260)]);
  await main.call('POST', `${biz}/orders`, {
    orderType: 'takeaway',
    items: [line(ids.paneer, 'Paneer tikka', 1, 260)],
    idempotencyKey: `ag-shot-till-${Date.now()}`,
  });
  await appOrder('other', 'MP-2219', [line(ids.paneer, 'Paneer tikka', 3, 260)]);

  const sessions = new Map<string, Page>();
  async function as(b: Browser, isTouch: boolean): Promise<Page> {
    const key = isTouch ? 'touch' : 'mouse';
    let page = sessions.get(key);
    if (!page) {
      const context = await b.newContext({ reducedMotion: 'reduce', hasTouch: isTouch });
      page = await context.newPage();
      page.setDefaultTimeout(30_000);
      for (let attempt = 0; ; attempt++) {
        try {
          await signIn(page, main.email);
          break;
        } catch (error) {
          if (attempt >= 4) throw error;
          await page.waitForTimeout(20_000);
        }
      }
      await passConsent(page);
      sessions.set(key, page);
    }
    return page;
  }

  const states: State[] = [
    {
      name: '01-pos-online-app-sheet',
      pos: true,
      path: (o) => `${o.business.base}/pos`,
      act: async (p) => void (await openApp(p, true)),
    },
    { name: '02-pos-bill-9-5', pos: true, path: (o) => `${o.business.base}/pos`, act: ringUp },
    {
      name: '03-pos-paid-to-app',
      pos: true,
      path: (o) => `${o.business.base}/pos`,
      act: async (p) => {
        await ringUp(p);
        await ticket(p).getByRole('button', { name: /^Mark paid to Swiggy/ }).click();
        await p.getByRole('region', { name: 'Paid' }).filter({ visible: true }).waitFor();
      },
    },
    { name: '04-orders-open-chips', path: (o) => `${o.business.base}/orders/pending` },
    {
      name: '05-kds-chips',
      path: (o) => `${o.business.base}/kitchen-display/orders`,
    },
    {
      name: '06-settings-online-apps',
      path: (o) => `${o.business.base}/settings/online-apps`,
      fullPage: true,
    },
  ];

  const only = process.env.SHOTS?.split(',').filter(Boolean);
  for (const state of states) {
    if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
    for (const width of WIDTHS) {
      const page = await as(browser, touch(width));
      for (const theme of THEMES) {
        await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
        await page.emulateMedia({ colorScheme: theme });
        for (let attempt = 0; ; attempt++) {
          try {
            if (state.pos) {
              await page.goto(`${main.business.base}/pos`);
              await page.evaluate(() => {
                for (const k of Object.keys(localStorage)) if (k.includes('pos-')) localStorage.removeItem(k);
              });
            }
            await page.goto(state.path(main));
            await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
            await settle(page);
            await state.act?.(page, width);
            break;
          } catch (error) {
            if (attempt >= 1) {
              throw new Error(`${state.name} @ ${width} ${theme}: ${String(error)}`, { cause: error });
            }
            await page.keyboard.press('Escape').catch(() => {});
            await page.waitForTimeout(3000);
          }
        }
        await page.waitForTimeout(500);
        await page.screenshot({
          path: `${OUT}${state.name}-${width}-${theme}.png`,
          fullPage: state.fullPage ?? false,
        });
      }
    }
  }
});
