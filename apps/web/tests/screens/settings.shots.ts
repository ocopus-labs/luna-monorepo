import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { configuredOwner, member, type Owner } from '../e2e/settings-fixtures';
import { seedMenu } from '../e2e/catalog-fixtures';
import { upgradeToPro } from '../e2e/orders-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of Settings (docs/frontend/design/screens/settings):
 * every section and the states the local API can produce, at 375 / 768 /
 * 1024 / 1280, light and dark.
 *
 *   SHOTS=s01,s02 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts settings
 */

const ROOT = fileURLToPath(new URL('../../../../docs/frontend/design/screens/settings/', import.meta.url));
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };
const ALL = [375, 768, 1024, 1280];
const W = [375, 1280];

interface State {
  name: string;
  path: string;
  widths: readonly number[];
  /** Sign in as someone other than the owner. */
  as?: 'manager';
  act?: (page: Page) => Promise<void>;
  full?: boolean;
}

const states: State[] = [
  { name: 's01-general', path: '/settings', widths: ALL, full: true },
  { name: 's02-general-manager', path: '/settings', widths: W, as: 'manager', full: true },
  { name: 's03-hours', path: '/settings/hours', widths: ALL, full: true },
  { name: 's04-payment-methods', path: '/settings/payment-methods', widths: W, full: true },
  { name: 's05-gateways', path: '/settings/payments/credentials', widths: ALL, full: true },
  { name: 's06-upi-qr', path: '/settings/payments', widths: W, full: true },
  { name: 's07-tax', path: '/settings/tax', widths: ALL, full: true },
  { name: 's08-online-store', path: '/settings/online-ordering', widths: W, full: true },
  { name: 's09-kitchen', path: '/settings/kitchen-stations', widths: W, full: true },
  { name: 's10-loyalty', path: '/settings/loyalty', widths: W, full: true },
  { name: 's11-features', path: '/settings/features', widths: ALL, full: true },
  { name: 's12-api-keys', path: '/settings/api-keys', widths: W, full: true },
  { name: 's13-appearance', path: '/settings/appearance', widths: W, full: true },
  {
    name: 's14-dirty-save-bar',
    path: '/settings/hours',
    widths: W,
    act: async (p) => {
      await p.getByRole('switch', { name: /Sunday/ }).click();
    },
  },
  {
    name: 's15-mobile-sections-sheet',
    path: '/settings/tax',
    widths: [375, 768],
    act: async (p) => {
      await p.getByRole('button', { name: /^Settings/ }).click();
      await p.getByRole('dialog').waitFor();
    },
  },
];

async function login(page: Page, email: string) {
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
}

test('settings screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only) for (const f of readdirSync(ROOT)) if (f.endsWith('.png')) rmSync(`${ROOT}${f}`);

  const host: Owner = await configuredOwner('shots-settings', 'Masala Junction', [
    'kds',
    'loyalty',
    'qr-ordering',
    'team',
  ]);
  // Kitchen routing is a Pro feature; needs E2E_SUPER_ADMIN_EMAIL/PASSWORD.
  if (!(await upgradeToPro(host).catch(() => false))) console.warn('not on Pro: kitchen shows the plan gate');
  const menu = await seedMenu(host).catch((e) => {
    console.warn('menu seed failed', e);
    return null;
  });
  if (menu) {
    const cat = (n: string) => menu.categories.find((c) => c.name === n)?.id;
    const st = `/api/v1/business/${host.business.id}/kitchen-stations`;
    const add = (name: string, displayColor: string, names: string[], sortOrder: number) =>
      host
        .call<{ station?: { id: string } }>('POST', st, {
          name,
          displayColor,
          sortOrder,
          categoryIds: names.map(cat).filter(Boolean),
        })
        .catch((e) => (console.warn('station seed failed', e), null));
    await add('Tandoor', '#c2410c', ['Starters', 'Breads'], 0);
    await add('Bar', '#2563eb', ['Drinks'], 1);
    const old = await add('Dessert counter', '#9333ea', [], 2);
    if (old?.station?.id) await host.call('DELETE', `${st}/${old.station.id}`).catch(() => {});
  }
  const manager = states.some((s) => s.as === 'manager' && (!only || only.some((o) => s.name.startsWith(o))))
    ? await member(host, 'shots-settings-mgr', 'manager')
    : null;

  for (const who of ['owner', 'manager'] as const) {
    const list = states.filter((s) => (s.as ?? 'owner') === who);
    if (!list.some((s) => !only || only.some((o) => s.name.startsWith(o)))) continue;
    const email = who === 'owner' ? host.email : manager?.email;
    if (!email) continue;
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    await login(page, email);
    for (const state of list) {
      if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
      for (const width of state.widths) {
        if (!WIDTHS.includes(width)) continue;
        for (const theme of THEMES) {
          await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
          await page.emulateMedia({ colorScheme: theme });
          await page.goto(`${host.business.base}${state.path}`);
          await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
          await settle(page);
          await state.act?.(page);
          await page.waitForTimeout(500);
          await page.screenshot({
            path: `${ROOT}${state.name}-${width}-${theme}.png`,
            fullPage: state.full === true,
          });
          await page.keyboard.press('Escape').catch(() => {});
          // Leave any dirty form without the guard.
          await page.reload().catch(() => {});
        }
      }
    }
    await context.close();
  }
});
