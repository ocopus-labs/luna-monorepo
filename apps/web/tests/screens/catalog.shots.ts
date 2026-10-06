import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { member, owner, seedMenu, type Owner } from '../e2e/catalog-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of the tenant shell and the catalog
 * (docs/frontend/design/screens/catalog): every screen and state at
 * 375/768/1280, light and dark, against the real local API. Loading, error
 * and forbidden states are produced by holding or failing the one request at
 * the network layer; everything else is real data.
 *
 *   SHOTS=02,13 WIDTHS=1280 pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts catalog
 */

const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/catalog/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];

interface State {
  name: string;
  path: string;
  as?: 'owner' | 'empty' | 'staff' | 'off';
  only?: readonly number[];
  setup?: (page: Page) => Promise<unknown>;
  act?: (page: Page) => Promise<void>;
  /** Don't wait for the network to settle (held requests). */
  noIdle?: boolean;
}

test('catalog screens', async ({ browser }) => {
  test.setTimeout(1_800_000);
  mkdirSync(OUT, { recursive: true });

  const main = await owner('shots-cat', 'Chai Point Indiranagar');
  const menu = await seedMenu(main);
  for (const group of [
    {
      name: 'Choose your bread',
      required: true,
      multiSelect: false,
      options: [
        { name: 'Butter naan', price: 0, sortOrder: 0 },
        { name: 'Garlic naan', price: 20, sortOrder: 1 },
        { name: 'Tandoori roti', price: 0, sortOrder: 2 },
      ],
    },
    {
      name: 'Extra sauces',
      required: false,
      multiSelect: true,
      minSelections: 0,
      maxSelections: 2,
      options: [
        { name: 'Mint chutney', price: 0, sortOrder: 0 },
        { name: 'Tamarind', price: 10, sortOrder: 1 },
        { name: 'Schezwan', price: 15, sortOrder: 2 },
      ],
    },
  ]) {
    await main.call('POST', `/api/v1/business/${main.business.id}/menu/modifier-groups`, group);
  }
  const empty = await owner('shots-cat-empty', 'Masala Street');
  await empty.call('POST', `/api/v1/business/${empty.business.id}/menu/categories`, {
    name: 'Starters',
  });
  const blank = await owner('shots-cat-blank', 'Filter Coffee Co');
  const off = await owner('shots-cat-off', 'Tiffin Room');
  await off.call('POST', `/api/v1/business/${off.business.id}/features/disable`, {
    featureKey: 'menu',
  });
  const staff = await member(main, 'shots-cat-staff', 'staff');

  const sessions = new Map<string, Page>();
  async function as(who: string, email: string): Promise<Page> {
    let page = sessions.get(who);
    if (!page) {
      const context = await browser.newContext({ reducedMotion: 'reduce' });
      page = await context.newPage();
      await signIn(page, email);
      await passConsent(page);
      sessions.set(who, page);
    }
    return page;
  }

  const b = (o: Owner) => o.business.base;
  const naan = menu.items.find((i) => i.name === 'Butter naan')!;
  const mains = menu.categories.find((c) => c.name === 'Mains')!;

  const states: (State & { user: [string, string] })[] = [
    { name: '01-home', path: `${b(main)}/dashboard`, user: ['owner', main.email] },
    { name: '02-items', path: `${b(main)}/menu/items`, user: ['owner', main.email] },
    {
      name: '03-items-filtered',
      path: `${b(main)}/menu/items?categoryId=${mains.id}`,
      user: ['owner', main.email],
    },
    {
      name: '04-items-selected',
      path: `${b(main)}/menu/items`,
      user: ['owner', main.email],
      act: async (p) => {
        await p.getByRole('checkbox', { name: 'Select Paneer tikka' }).check();
        await p.getByRole('checkbox', { name: 'Select Dal makhani' }).check();
      },
    },
    {
      name: '05-items-loading',
      path: `${b(main)}/menu/items`,
      user: ['owner', main.email],
      noIdle: true,
      setup: (p) => p.route('**/menu/items?*', () => new Promise(() => {})),
    },
    {
      name: '06-items-error',
      path: `${b(main)}/menu/items`,
      user: ['owner', main.email],
      setup: (p) =>
        p.route('**/menu/items?*', (r) =>
          r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"x"}' }),
        ),
    },
    {
      name: '07-items-forbidden',
      path: `${b(main)}/menu/items`,
      user: ['owner', main.email],
      setup: (p) =>
        p.route('**/menu/items?*', (r) =>
          r.fulfill({
            status: 403,
            contentType: 'application/json',
            body: '{"message":"Forbidden"}',
          }),
        ),
    },
    { name: '08-items-empty', path: `${b(empty)}/menu/items`, user: ['empty', empty.email] },
    {
      name: '09-items-no-categories',
      path: `${b(blank)}/menu/items`,
      user: ['blank', blank.email],
    },
    { name: '10-items-staff', path: `${b(main)}/menu/items`, user: ['staff', staff.email] },
    { name: '11-menu-off', path: `${b(off)}/menu/items`, user: ['off', off.email] },
    { name: '12-item-new', path: `${b(main)}/menu/items/new`, user: ['owner', main.email] },
    {
      name: '13-item-new-errors',
      path: `${b(main)}/menu/items/new`,
      user: ['owner', main.email],
      act: async (p) => {
        await p.getByRole('button', { name: 'Add item' }).last().click();
      },
    },
    {
      name: '14-item-edit',
      path: `${b(main)}/menu/items/${naan.id}`,
      user: ['owner', main.email],
    },
    {
      name: '15-item-staff',
      path: `${b(main)}/menu/items/${naan.id}`,
      user: ['staff', staff.email],
    },
    { name: '16-categories', path: `${b(main)}/menu/categories`, user: ['owner', main.email] },
    {
      name: '17-categories-sheet',
      path: `${b(main)}/menu/categories`,
      user: ['owner', main.email],
      act: async (p) => {
        await p.getByRole('button', { name: 'Add category' }).first().click();
        await p.getByRole('dialog').waitFor();
      },
    },
    {
      name: '18-categories-reordered',
      path: `${b(main)}/menu/categories`,
      user: ['owner', main.email],
      act: async (p) => {
        await p.getByRole('button', { name: 'Move Drinks' }).focus();
        await p.keyboard.press('Alt+ArrowUp');
      },
    },
    {
      name: '19-categories-empty',
      path: `${b(blank)}/menu/categories`,
      user: ['blank', blank.email],
    },
    { name: '22-modifiers', path: `${b(main)}/menu/modifiers`, user: ['owner', main.email] },
    {
      name: '23-modifier-sheet',
      path: `${b(main)}/menu/modifiers?new=1`,
      user: ['owner', main.email],
      act: async (p) => {
        await p.getByRole('dialog').waitFor();
      },
    },
    { name: '20-pos-layout', path: `${b(main)}/menu/pos-layout`, user: ['owner', main.email] },
    {
      name: '21-more-sheet',
      path: `${b(main)}/menu/items`,
      user: ['owner', main.email],
      only: [375],
      act: async (p) => {
        await p.getByRole('button', { name: 'More' }).click();
        await p.getByRole('dialog').waitFor();
      },
    },
  ];

  const only = process.env.SHOTS?.split(',').filter(Boolean);
  for (const state of states) {
    if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
    const page = await as(...state.user);
    for (const width of state.only ?? WIDTHS) {
      if (!WIDTHS.includes(width)) continue;
      for (const theme of THEMES) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await state.setup?.(page);
        await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(state.path);
        if (!state.noIdle) {
          await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
          await settle(page);
        } else {
          await page.waitForTimeout(800);
        }
        await state.act?.(page);
        await page.waitForTimeout(400);
        const dialog = await page
          .getByRole('dialog')
          .isVisible()
          .catch(() => false);
        await page.screenshot({
          path: `${OUT}${state.name}-${width}-${theme}.png`,
          fullPage: !dialog,
        });
      }
    }
  }
});
