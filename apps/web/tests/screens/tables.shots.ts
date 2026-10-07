import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { seedTablesScenario, tablesOwner, type TablesScenario } from '../e2e/tables-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of Tables, Reservations and the Waitlist
 * (docs/frontend/design/screens/tables): each state of tables-brief that the
 * local API can produce, at 375, 1280 and tablet landscape (1180 × 820),
 * light and dark.
 *
 *   SHOTS=t01,t05 WIDTHS=1280 THEMES=dark pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts tables
 */

const ROOT = fileURLToPath(new URL('../../../../docs/frontend/design/screens/tables/', import.meta.url));
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 1180, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 1180: 820, 1280: 800 };

interface State {
  name: string;
  path: (s: TablesScenario) => string;
  widths: readonly number[];
  setup?: (page: Page) => Promise<unknown>;
  act?: (page: Page, width: number) => Promise<void>;
}

const W = [375, 1280];
const T = [1180, 1280];

const states: State[] = [
  { name: 't01-floor', path: () => '/tables/layout', widths: [375, 1180, 1280] },
  {
    name: 't02-floor-seated-panel',
    path: () => '/tables/layout',
    widths: W,
    act: async (p) => {
      await p.getByRole('button', { name: /^T2, seated/ }).click();
      await p.getByText('Paneer tikka').first().waitFor();
    },
  },
  {
    name: 't03-floor-free-panel',
    path: () => '/tables/layout',
    widths: [1280],
    act: async (p) => {
      await p.getByRole('button', { name: /^T3, free/ }).click();
    },
  },
  {
    name: 't04-host-rail-seating',
    path: () => '/tables/layout',
    widths: T,
    act: async (p) => {
      await p.getByRole('complementary', { name: 'Up next' }).getByRole('button', { name: 'Seat' }).first().click();
    },
  },
  { name: 't05-host-view', path: () => '/tables/layout?host=1', widths: [1180] },
  {
    name: 't06-editor',
    path: () => '/tables/layout',
    widths: T,
    act: async (p) => {
      await p.getByRole('button', { name: 'Edit layout' }).click();
      const editor = p.getByRole('region', { name: 'Floor plan editor' });
      await editor.getByRole('button', { name: /^T5,/ }).click();
    },
  },
  {
    name: 't07-editor-multi-guides',
    path: () => '/tables/layout',
    widths: [1280],
    act: async (p) => {
      await p.getByRole('button', { name: 'Edit layout' }).click();
      const editor = p.getByRole('region', { name: 'Floor plan editor' });
      const t2 = editor.getByRole('button', { name: /^T2,/ });
      const box = await t2.boundingBox();
      if (!box) return;
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await p.mouse.down();
      await p.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 4, { steps: 8 });
    },
  },
  { name: 't08-cards', path: () => '/tables/layout', widths: [1280], setup: (p) => p.evaluate(() => localStorage.setItem('device:tables-view', JSON.stringify({ v: 'cards', at: Date.now() }))) },
  { name: 't09-reservations', path: () => '/tables/reservations', widths: W },
  { name: 't10-reservations-timeline', path: () => '/tables/reservations', widths: T, setup: (p) => p.evaluate(() => localStorage.setItem('device:reservations-view', JSON.stringify({ v: 'timeline', at: Date.now() }))) },
  {
    name: 't11-new-booking',
    path: () => '/tables/reservations',
    widths: W,
    act: async (p) => {
      await p.getByRole('button', { name: 'New booking' }).first().click();
      await p.getByRole('dialog', { name: 'New booking' }).waitFor();
    },
  },
  {
    name: 't12-seat-booking',
    path: () => '/tables/reservations',
    widths: [1280],
    act: async (p) => {
      await p.getByRole('region', { name: 'Next up' }).getByRole('button', { name: 'Seat' }).click();
    },
  },
  { name: 't13-waitlist', path: () => '/tables/waitlist', widths: W },
  {
    name: 't14-waitlist-undo',
    path: () => '/tables/waitlist',
    widths: [1280],
    act: async (p) => {
      await p.getByRole('button', { name: /^More for Ravi/ }).click();
      await p.getByRole('menuitem', { name: 'Remove from the list' }).click();
    },
  },
  { name: 't15-qr', path: () => '/tables/qr', widths: W },
  { name: 't16-qr-print', path: () => '/tables/qr/print?layout=tent', widths: [1280] },
];

test('tables screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only) for (const f of readdirSync(ROOT)) if (f.endsWith('.png')) rmSync(`${ROOT}${f}`);

  const host = await tablesOwner('shots-tables', 'Masala Junction');
  const s = await seedTablesScenario(host);
  await host.call('POST', `/api/v1/business/${host.business.id}/qr/tables/all`).catch(() => {});

  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, host.email);
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);

  for (const state of states) {
    if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
    for (const width of state.widths) {
      if (!WIDTHS.includes(width)) continue;
      for (const theme of THEMES) {
        await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
        await page.emulateMedia({ colorScheme: theme });
        for (let attempt = 0; ; attempt++) {
          try {
            await page.goto(`${host.business.base}/dashboard`);
            await page.evaluate(() => {
              for (const k of Object.keys(localStorage)) if (k.includes('tables-') || k.includes('reservations-')) localStorage.removeItem(k);
            });
            await state.setup?.(page);
            await page.goto(`${host.business.base}${state.path(s)}`);
            await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
            await settle(page);
            await state.act?.(page, width);
            break;
          } catch (error) {
            if (attempt >= 1) throw new Error(`${state.name} @ ${width} ${theme}: ${String(error)}`, { cause: error });
            await page.keyboard.press('Escape').catch(() => {});
            await page.waitForTimeout(3000);
          }
        }
        await page.waitForTimeout(600);
        await page.screenshot({ path: `${ROOT}${state.name}-${width}-${theme}.png` });
        await page.mouse.up().catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
      }
    }
  }
  await context.close();
});
