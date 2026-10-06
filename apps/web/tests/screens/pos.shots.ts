import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { member, owner, type Owner } from '../e2e/catalog-fixtures';
import { seedPosMenu, seedTables } from '../e2e/pos-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of the till (docs/frontend/design/screens/pos):
 * each screen and state at 375/768/1280, light and dark, against the real
 * local API. Loading and error states hold or fail the one request.
 *
 *   SHOTS=02,06 WIDTHS=1280 pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts pos
 */

const OUT = fileURLToPath(new URL('../../../../docs/frontend/design/screens/pos/', import.meta.url));
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];

interface State {
  name: string;
  path: (o: Owner) => string;
  user: 'owner' | 'staff' | 'viewer';
  only?: readonly number[];
  setup?: (page: Page) => Promise<unknown>;
  act?: (page: Page, width: number) => Promise<void>;
  noIdle?: boolean;
}

const tile = (p: Page, name: string) => p.locator('[data-tile-button]').filter({ hasText: name });
const phone = (w: number) => w < 768;

async function openBill(p: Page, w: number) {
  if (phone(w)) {
    await p.getByRole('button', { name: /^View bill|^Bill is empty/ }).click();
    await p.getByRole('dialog', { name: 'Bill' }).waitFor();
  }
}
async function closeBill(p: Page, w: number) {
  if (phone(w)) await p.keyboard.press('Escape');
}

async function dosa(p: Page) {
  await tile(p, 'Masala dosa').click();
  const d = p.getByRole('dialog', { name: 'Masala dosa' });
  await d.getByRole('radio', { name: /Large/ }).click();
  await d.getByRole('button', { name: /Tamarind/ }).click();
  await d.getByRole('button', { name: /Ghee roast/ }).click();
  await d.getByRole('button', { name: /^Add · / }).click();
  await d.waitFor({ state: 'hidden' });
}

async function sale(p: Page, w: number, table = true) {
  await dosa(p);
  await tile(p, 'Masala chai').click();
  await tile(p, 'Masala chai').click();
  await tile(p, 'Paneer tikka').click();
  await openBill(p, w);
  if (table) {
    await p.getByRole('button', { name: 'Choose a table' }).click();
    await p.getByRole('button', { name: /^Table T2, / }).click();
  } else {
    await p.getByRole('radio', { name: 'Takeaway' }).click();
  }
  await p.locator('[data-quote-total]').filter({ visible: true }).first().waitFor();
}

async function charge(p: Page, w: number) {
  await sale(p, w, false);
  await p.getByRole('button', { name: /^Charge/ }).filter({ visible: true }).click();
  await p.getByRole('dialog', { name: 'Take payment' }).waitFor();
}

test('pos screens', async ({ browser }) => {
  test.setTimeout(2_400_000);
  mkdirSync(OUT, { recursive: true });

  // The free plan has room for tables or a team: the main till has tables;
  // a counter (no tables) has a cashier; a third business has a viewer.
  const main = await owner('shots-pos', 'Chai Point Indiranagar');
  const ids = await seedPosMenu(main);
  await seedTables(main);
  // Photos on some items (not all), as a real menu has them.
  const photo = (id: string) => `https://images.unsplash.com/${id}?w=640&q=70&auto=format&fm=jpg`;
  for (const [itemId, image] of [
    [ids.dosa, photo('photo-1668236543090-82eba5ee5976')],
    [ids.paneer, photo('photo-1567188040759-fb8a883dc6d8')],
    [ids.coffee, photo('photo-1561336313-0bd5e0b27ec8')],
  ] as const) {
    await main.call('PATCH', `/api/v1/business/${main.business.id}/menu/items/${itemId}`, { image });
  }
  const counter = await owner('shots-pos-counter', 'Chai Point Koramangala');
  await seedPosMenu(counter);
  const staff = await member(counter, 'shots-pos-staff', 'staff');
  const viewing = await owner('shots-pos-viewing', 'Chai Point HSR');
  const viewer = await member(viewing, 'shots-pos-viewer', 'viewer');
  const home = { owner: main, staff: counter, viewer: viewing };
  const emails = { owner: main.email, staff: staff.email, viewer: viewer.email };

  const sessions = new Map<string, Page>();
  async function as(who: State['user']): Promise<Page> {
    let page = sessions.get(who);
    if (!page) {
      const context = await browser.newContext({ reducedMotion: 'reduce' });
      page = await context.newPage();
      // A stuck step should fail the shot, not hang the run.
      page.setDefaultTimeout(30_000);
      // Better Auth limits sign-ins per IP; wait the window out and try again.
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

  const till = (o: Owner) => `${o.business.base}/pos`;
  const states: State[] = [
    { name: '01-till-empty', path: till, user: 'owner' },
    { name: '02-till-sale', path: till, user: 'owner', act: async (p, w) => sale(p, w) },
    {
      name: '03-choices',
      path: till,
      user: 'owner',
      act: async (p) => {
        await tile(p, 'Masala dosa').click();
        const d = p.getByRole('dialog', { name: 'Masala dosa' });
        await d.getByRole('radio', { name: /Large/ }).click();
        await d.getByRole('button', { name: /Garlic/ }).click();
      },
    },
    {
      name: '04-choices-required',
      path: till,
      user: 'owner',
      act: async (p) => {
        await tile(p, 'Masala dosa').click();
        await p.getByRole('button', { name: /^Add · / }).click();
      },
    },
    {
      name: '05-table-picker',
      path: till,
      user: 'owner',
      only: [768, 1280],
      act: async (p, w) => {
        await tile(p, 'Masala chai').click();
        await openBill(p, w);
        await p.getByRole('button', { name: 'Choose a table' }).click();
        await p.getByRole('dialog', { name: 'Choose a table' }).waitFor();
      },
    },
    {
      name: '06-payment-cash',
      path: till,
      user: 'owner',
      act: async (p, w) => {
        await charge(p, w);
        const pay = p.getByRole('dialog', { name: 'Take payment' });
        await pay.getByRole('group', { name: 'Cash handed over' }).getByRole('button').last().click();
      },
    },
    {
      name: '07-payment-split',
      path: till,
      user: 'owner',
      act: async (p, w) => {
        await charge(p, w);
        const pay = p.getByRole('dialog', { name: 'Take payment' });
        await pay.getByRole('radio', { name: 'Split' }).click();
        await pay.getByRole('radiogroup', { name: 'Part 2 method' }).getByRole('radio', { name: 'UPI' }).click();
      },
    },
    {
      name: '08-receipt',
      path: till,
      user: 'owner',
      act: async (p, w) => {
        await charge(p, w);
        await p.getByRole('dialog', { name: 'Take payment' }).getByRole('button', { name: /^Record/ }).click();
        await p.getByRole('dialog', { name: 'Paid' }).waitFor();
      },
    },
    {
      name: '09-discount-needs-manager',
      path: till,
      user: 'staff',
      only: [768, 1280],
      act: async (p, w) => {
        await tile(p, 'Paneer tikka').click();
        await openBill(p, w);
        await p.keyboard.press('F9');
        const d = p.getByRole('dialog', { name: 'Discount' });
        await d.getByLabel('Percent off').fill('25');
        await d.getByRole('button', { name: 'Apply' }).click();
        await p.getByText('This discount needs a manager').filter({ visible: true }).first().waitFor();
      },
    },
    {
      name: '10-customer',
      path: till,
      user: 'owner',
      only: [768, 1280],
      act: async (p, w) => {
        await tile(p, 'Masala chai').click();
        await openBill(p, w);
        await p.getByRole('button', { name: 'Add customer' }).click();
        const s = p.getByRole('dialog', { name: 'Customer' });
        await s.getByLabel('Mobile number').fill('98765 43210');
        await s.getByRole('button', { name: 'Find customer' }).click();
        await s.getByLabel('Name').waitFor();
      },
    },
    {
      name: '11-parked',
      path: till,
      user: 'owner',
      only: [768, 1280],
      act: async (p, w) => {
        await tile(p, 'Lime soda').click();
        await p.keyboard.press('F4');
        await p.getByRole('dialog', { name: 'Park this sale' }).getByLabel('Name it').fill('Ravi, window seat');
        await p.getByRole('button', { name: 'Park sale' }).click();
        await closeBill(p, w);
        await p.keyboard.press('F6');
        await p.getByRole('dialog', { name: 'Parked sales' }).waitFor();
      },
    },
    {
      name: '12-quote-error',
      path: till,
      user: 'owner',
      setup: (p) =>
        p.route('**/orders/quote', (r) =>
          r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"x"}' }),
        ),
      act: async (p, w) => {
        await tile(p, 'Masala chai').click();
        await openBill(p, w);
        await p.getByText('Total unavailable', { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 15_000 });
      },
    },
    {
      name: '13-loading',
      path: till,
      user: 'owner',
      noIdle: true,
      setup: (p) => p.route('**/business/*/menu', () => new Promise(() => {})),
    },
    {
      name: '14-menu-error',
      path: till,
      user: 'owner',
      setup: (p) =>
        p.route('**/business/*/menu', (r) =>
          r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"x"}' }),
        ),
    },
    { name: '15-viewer', path: till, user: 'viewer' },
    {
      name: '16-shortcuts',
      path: till,
      user: 'owner',
      only: [1280],
      act: async (p) => {
        await p.keyboard.press('F1');
        await p.getByRole('dialog', { name: 'Keyboard shortcuts' }).waitFor();
      },
    },
  ];

  const only = process.env.SHOTS?.split(',').filter(Boolean);
  for (const state of states) {
    if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
    const page = await as(state.user);
    for (const width of state.only ?? WIDTHS) {
      if (!WIDTHS.includes(width)) continue;
      for (const theme of THEMES) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        // Every shot starts from an empty till.
        await page.goto(till(home[state.user]));
        await page.evaluate(() => {
          for (const k of Object.keys(localStorage)) if (k.includes(':pos-')) localStorage.removeItem(k);
        });
        await state.setup?.(page);
        await page.setViewportSize({ width, height: width === 375 ? 812 : width === 768 ? 1024 : 860 });
        await page.emulateMedia({ colorScheme: theme });
        // One retry: the dev API's per-IP limit can fail a read mid-run.
        for (let attempt = 0; ; attempt++) {
          try {
            await page.goto(state.path(home[state.user]));
            if (!state.noIdle) {
              await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
              await settle(page);
            } else {
              await page.waitForTimeout(800);
            }
            await state.act?.(page, width);
            break;
          } catch (error) {
            if (attempt >= 1) throw error;
            await page.keyboard.press('Escape').catch(() => {});
            await page.evaluate(() => {
              for (const k of Object.keys(localStorage)) if (k.includes(':pos-')) localStorage.removeItem(k);
            });
            await page.waitForTimeout(5000);
          }
        }
        await page.waitForTimeout(450);
        const file = `${OUT}${state.name}-${width}-${theme}.png`;
        // Windows can briefly lock a file another process is reading; try again.
        await page.screenshot({ path: file }).catch(async () => {
          await page.waitForTimeout(1000);
          await page.screenshot({ path: file });
        });
      }
    }
  }
});
