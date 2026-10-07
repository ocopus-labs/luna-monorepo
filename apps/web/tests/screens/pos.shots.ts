import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { member, owner, setFeature, type Owner } from '../e2e/catalog-fixtures';
import { seatOrder, seedPosMenu, seedTables } from '../e2e/pos-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of the till (docs/frontend/design/screens/pos):
 * each state of pos-redesign-brief §14 that the local API can produce, at
 * 375 / 768 / 1024 / 1280, light and dark. Loading and error states hold or
 * fail the one request.
 *
 *   SHOTS=02,10 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts pos
 */

const OUT = fileURLToPath(new URL('../../../../docs/frontend/design/screens/pos/', import.meta.url));
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };

type Who = 'owner' | 'staff' | 'accountant';
interface State {
  name: string;
  user: Who;
  only?: readonly number[];
  /** Before the till loads (routes, device settings). */
  setup?: (page: Page) => Promise<unknown>;
  act?: (page: Page, width: number) => Promise<void>;
  noIdle?: boolean;
}

const tile = (p: Page, name: string) =>
  p.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();
const visible = (p: Page, sel: string) => p.locator(sel).filter({ visible: true }).first();
const phone = (w: number) => w < 768;

async function openTicket(p: Page, w: number) {
  if (!phone(w)) return;
  await p.getByRole('button', { name: /view order|No items yet/ }).click();
  await p.getByRole('dialog', { name: 'Order' }).waitFor();
}

async function dosa(p: Page) {
  await tile(p, 'Masala dosa').click();
  const panel = p.getByRole('region', { name: 'Choices for Masala dosa' }).filter({ visible: true });
  await panel.getByRole('radio', { name: /Large/ }).click();
  await panel.getByRole('button', { name: /Tamarind/ }).click();
  await panel.getByRole('button', { name: /Ghee roast/ }).click();
  await panel.getByRole('button', { name: /^Add · / }).click();
  await panel.waitFor({ state: 'hidden' });
}

async function build(p: Page, w: number, type: 'takeaway' | 'dine_in') {
  await dosa(p);
  await tile(p, 'Masala chai').click();
  await tile(p, 'Masala chai').click();
  await tile(p, 'Paneer tikka').click();
  await openTicket(p, w);
  const order = p.getByRole('region', { name: /New order/ }).filter({ visible: true });
  if (type === 'takeaway') {
    await order.getByRole('button', { name: /^Order type/ }).click();
    await p.getByRole('menuitem', { name: 'Takeaway' }).click();
  } else {
    await order.getByRole('button', { name: 'Choose a table' }).click();
    if (phone(w)) await p.getByRole('dialog', { name: 'Tables' }).waitFor();
    await p.getByRole('button', { name: /^Table T2\W+Free/ }).click();
    if (phone(w)) await openTicket(p, w);
  }
  await visible(p, '[data-quote-total]').waitFor();
}

async function charge(p: Page, w: number) {
  await build(p, w, 'takeaway');
  const scope = phone(w) ? p.getByRole('dialog', { name: 'Order' }) : p.getByRole('complementary', { name: 'Order' });
  await scope.getByRole('button', { name: /^Charge/ }).click();
  await p.getByRole('region', { name: 'Take payment' }).filter({ visible: true }).waitFor();
}

test('pos screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  mkdirSync(OUT, { recursive: true });
  if (!process.env.SHOTS) {
    for (const f of readdirSync(OUT)) if (f.endsWith('.png')) rmSync(`${OUT}${f}`);
  }

  // The free plan has room for tables or a team: the main till has tables
  // and photos; a counter (no tables) has a cashier; a third has an accountant.
  const main = await owner('shots-pos', 'Chai Point Indiranagar');
  const ids = await seedPosMenu(main);
  const tables = await seedTables(main);
  const photo = (id: string) => `https://images.unsplash.com/${id}?w=640&q=70&auto=format&fm=jpg`;
  for (const [itemId, image] of [
    [ids.dosa, photo('photo-1668236543090-82eba5ee5976')],
    [ids.paneer, photo('photo-1567188040759-fb8a883dc6d8')],
    [ids.chai, photo('photo-1571934811356-5cc061b6821f')],
    [ids.coldCoffee, photo('photo-1517701604599-bb29b565090c')],
    [ids.coffee, photo('photo-1561336313-0bd5e0b27ec8')],
  ] as const) {
    await main.call('PATCH', `/api/v1/business/${main.business.id}/menu/items/${itemId}`, { image });
  }
  await main.call('PUT', `/api/v1/business/${main.business.id}/qr/settings`, {
    enabled: true,
    vpa: 'chaipoint@okaxis',
    merchantName: 'Chai Point',
  });
  const seated = await seatOrder(main, tables[0]!.id, [
    { menuItemId: ids.paneer, name: 'Paneer tikka', quantity: 2, basePrice: 260 },
    { menuItemId: ids.chai, name: 'Masala chai', quantity: 2, basePrice: 40 },
  ]);
  void seated;
  const counter = await owner('shots-pos-counter', 'Chai Point Koramangala');
  await seedPosMenu(counter);
  await setFeature(counter, 'tables', false).catch(() => {});
  const staff = await member(counter, 'shots-pos-staff', 'staff');
  const books = await owner('shots-pos-books', 'Chai Point HSR');
  const accountant = await member(books, 'shots-pos-accountant', 'accountant');
  const home: Record<Who, Owner> = { owner: main, staff: counter, accountant: books };
  const emails: Record<Who, string> = { owner: main.email, staff: staff.email, accountant: accountant.email };

  const sessions = new Map<Who, Page>();
  async function as(who: Who): Promise<Page> {
    let page = sessions.get(who);
    if (!page) {
      const context = await browser.newContext({ reducedMotion: 'reduce' });
      page = await context.newPage();
      page.setDefaultTimeout(30_000);
      for (let attempt = 0; ; attempt++) {
        try {
          await signIn(page, emails[who]);
          break;
        } catch (error) {
          if (attempt >= 4) throw error;
          await page.waitForTimeout(20_000);
        }
      }
      await passConsent(page);
      sessions.set(who, page);
    }
    return page;
  }

  const states: State[] = [
    { name: '01-till-empty', user: 'owner' },
    { name: '02-dine-in-order', user: 'owner', act: (p, w) => build(p, w, 'dine_in') },
    {
      name: '03-compact-tiles',
      user: 'owner',
      only: [768, 1024, 1280],
      setup: (p) => p.evaluate(() => localStorage.setItem('device:pos-tile-density', JSON.stringify({ v: 'compact', at: Date.now() }))),
      act: async (p) => {
        await tile(p, 'Masala chai').click();
        await tile(p, 'Lime soda').click();
      },
    },
    {
      name: '04-line-selected',
      user: 'owner',
      only: [768, 1024, 1280],
      act: async (p, w) => {
        await build(p, w, 'dine_in');
        await p.getByRole('button', { name: /^1×\s*Masala dosa/ }).filter({ visible: true }).first().click();
      },
    },
    {
      name: '05-expanding-tile',
      user: 'owner',
      only: [768, 1024, 1280],
      act: async (p) => {
        await tile(p, 'Cold coffee').click();
        await p.getByRole('group', { name: /Cold coffee: choose and add/ }).waitFor();
      },
    },
    {
      name: '06-modifiers',
      user: 'owner',
      act: async (p) => {
        await tile(p, 'Masala chai').click();
        await tile(p, 'Masala dosa').click();
        const panel = p.getByRole('region', { name: 'Choices for Masala dosa' }).filter({ visible: true });
        await panel.getByRole('radio', { name: /Large/ }).click();
        await panel.getByRole('button', { name: /Garlic/ }).click();
      },
    },
    {
      name: '07-modifiers-required',
      user: 'owner',
      act: async (p) => {
        await tile(p, 'Masala dosa').click();
        const panel = p.getByRole('region', { name: 'Choices for Masala dosa' }).filter({ visible: true });
        await panel.getByRole('button', { name: /^Add · / }).click();
        await panel.getByRole('alert').first().waitFor();
      },
    },
    {
      name: '08-tables',
      user: 'owner',
      act: async (p, w) => {
        if (w >= 1024) await p.getByRole('button', { name: 'Tables' }).click();
        else {
          await p.getByRole('button', { name: 'Open menu' }).click();
          await p.getByRole('dialog').getByRole('button', { name: 'Tables' }).click();
        }
        await p.getByRole('region', { name: 'Tables' }).filter({ visible: true }).waitFor();
        await p.getByRole('button', { name: /^Table T1\W+Occupied/ }).click();
      },
    },
    {
      name: '09-open-orders',
      user: 'owner',
      act: async (p, w) => {
        if (w >= 1024) await p.getByRole('button', { name: /^Open orders/ }).click();
        else {
          await p.getByRole('button', { name: 'Open menu' }).click();
          await p.getByRole('dialog').getByRole('button', { name: /Open orders/ }).click();
        }
        await p.getByRole('list', { name: 'Unpaid orders' }).filter({ visible: true }).waitFor();
      },
    },
    {
      name: '10-payment-cash',
      user: 'owner',
      act: async (p, w) => {
        await charge(p, w);
        const pay = p.getByRole('region', { name: 'Take payment' }).filter({ visible: true });
        await pay.getByRole('group', { name: 'Cash handed over' }).getByRole('button').nth(4).click();
      },
    },
    {
      name: '11-payment-upi',
      user: 'owner',
      act: async (p, w) => {
        await charge(p, w);
        await p.getByRole('region', { name: 'Take payment' }).filter({ visible: true }).getByRole('radio', { name: 'UPI' }).click();
        await p.waitForTimeout(800);
      },
    },
    {
      name: '12-payment-split',
      user: 'owner',
      act: async (p, w) => {
        await charge(p, w);
        const pay = p.getByRole('region', { name: 'Take payment' }).filter({ visible: true });
        await pay.getByRole('radio', { name: 'Split' }).click();
        await pay.getByRole('radiogroup', { name: 'Part 2 method' }).getByRole('radio', { name: 'UPI' }).click();
      },
    },
    {
      name: '13-paid-change',
      user: 'owner',
      act: async (p, w) => {
        await charge(p, w);
        const pay = p.getByRole('region', { name: 'Take payment' }).filter({ visible: true });
        await pay.getByRole('group', { name: 'Cash handed over' }).getByRole('button').nth(4).click();
        await pay.getByRole('button', { name: /^Record/ }).click();
        await p.getByRole('region', { name: 'Paid' }).filter({ visible: true }).waitFor();
      },
    },
    {
      name: '14-discount-over-limit',
      user: 'staff',
      act: async (p, w) => {
        await tile(p, 'Paneer tikka').click();
        await openTicket(p, w);
        await p.keyboard.press('F9');
        const d = p.getByRole('dialog', { name: 'Discount' });
        await d.getByLabel('Percent off').fill('25');
        await d.getByRole('button', { name: 'Apply' }).click();
        await p.getByText('25% is over your 20% limit.').filter({ visible: true }).first().waitFor();
      },
    },
    {
      name: '15-quote-failed',
      user: 'owner',
      setup: (p) => p.route('**/orders/quote', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"x"}' })),
      act: async (p, w) => {
        await tile(p, 'Masala chai').click();
        await openTicket(p, w);
        await p.getByText('Total unavailable', { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 20_000 });
      },
    },
    { name: '16-loading', user: 'owner', noIdle: true, setup: (p) => p.route('**/business/*/menu', () => new Promise(() => {})) },
    {
      name: '17-menu-error',
      user: 'owner',
      setup: (p) => p.route('**/business/*/menu', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"x"}' })),
    },
    { name: '18-accountant', user: 'accountant' },
    {
      name: '19-new-round',
      user: 'owner',
      only: [768, 1280],
      act: async (p, w) => {
        if (w >= 1024) await p.getByRole('button', { name: 'Tables' }).click();
        else {
          await p.getByRole('button', { name: 'Open menu' }).click();
          await p.getByRole('dialog').getByRole('button', { name: 'Tables' }).click();
        }
        await p.getByRole('button', { name: /^Table T1\W+Occupied/ }).click();
        await p.getByRole('button', { name: 'Add items' }).click();
        await tile(p, 'Lime soda').click();
        await visible(p, '[data-quote-total]').waitFor();
      },
    },
    {
      name: '20-nav-sheet',
      user: 'owner',
      only: [375, 768],
      act: async (p) => {
        await p.getByRole('button', { name: 'Open menu' }).click();
        await p.getByRole('dialog').waitFor();
      },
    },
    {
      name: '21-phone-ticket',
      user: 'owner',
      only: [375],
      act: async (p, w) => {
        await build(p, w, 'takeaway');
      },
    },
    {
      name: '22-shortcuts',
      user: 'owner',
      only: [1280],
      act: async (p) => {
        await p.keyboard.press('F1');
        await p.getByRole('dialog', { name: 'Keyboard shortcuts' }).waitFor();
      },
    },
    { name: '23-counter-takeaway-only', user: 'staff', only: [1024], act: async (p) => void (await tile(p, 'Masala chai').click()) },
  ];

  const only = process.env.SHOTS?.split(',').filter(Boolean);
  for (const state of states) {
    if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
    const page = await as(state.user);
    const at = home[state.user];
    for (const width of state.only ?? WIDTHS) {
      if (!WIDTHS.includes(width)) continue;
      for (const theme of THEMES) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
        await page.emulateMedia({ colorScheme: theme });
        for (let attempt = 0; ; attempt++) {
          try {
            // Every shot starts from an empty till.
            await page.goto(`${at.business.base}/pos`);
            await page.evaluate(() => {
              for (const k of Object.keys(localStorage)) if (k.includes('pos-')) localStorage.removeItem(k);
            });
            await state.setup?.(page);
            await page.goto(`${at.business.base}/pos`);
            if (!state.noIdle) {
              await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
              await settle(page);
            } else {
              await page.waitForTimeout(800);
            }
            await state.act?.(page, width);
            break;
          } catch (error) {
            if (attempt >= 1) throw new Error(`${state.name} @ ${width} ${theme}: ${String(error)}`, { cause: error });
            await page.keyboard.press('Escape').catch(() => {});
            await page.waitForTimeout(4000);
          }
        }
        await page.waitForTimeout(450);
        const file = `${OUT}${state.name}-${width}-${theme}.png`;
        await page.screenshot({ path: file }).catch(async () => {
          await page.waitForTimeout(1000);
          await page.screenshot({ path: file });
        });
      }
    }
  }
});
