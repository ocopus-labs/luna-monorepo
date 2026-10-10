import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { settle } from '../e2e/support';
import { demote, signInAdmin, superAdmin, type Admin } from '../e2e/admin-fixtures';
import { clearRevenueSeed, seedRevenue } from '../e2e/revenue-fixtures';

/**
 * Design-review screenshots of platform admin phase C (platform-admin brief
 * §15.1, §17.3): pa10 Revenue, pa11 Analytics, pa12 Monitoring, pa16
 * Announcements, pa17 AI providers, at 1024/1280 (plus 375 for pa10), light
 * and dark, as `paNN-<state>-<width>-<theme>.png`. Real API states over the
 * seeded ledger (`revenue-fixtures.ts`, removed again afterwards); network
 * stubs only for loading/error states.
 *
 *   E2E_BASE_URL=http://localhost:5174 E2E_API_URL=http://localhost:3001 \
 *   pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts platform-admin-revenue
 */

const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/platform-admin/', import.meta.url),
);
const ADMIN = [1024, 1280] as const;
const WITH_PHONE = [375, 1024, 1280] as const;
const THEMES = ['light', 'dark'] as const;

interface State {
  name: string;
  path: string;
  widths?: readonly number[];
  setup?: (page: Page) => Promise<unknown>;
  act?: (page: Page) => Promise<void>;
}

async function shoot(page: Page, states: State[]) {
  mkdirSync(OUT, { recursive: true });
  const only = process.env.SHOTS?.split(',').filter(Boolean);
  for (const state of states) {
    if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
    for (const width of state.widths ?? ADMIN) {
      for (const theme of THEMES) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await state.setup?.(page);
        await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(state.path);
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await settle(page);
        await state.act?.(page);
        await page.waitForTimeout(600);
        const overlay = await page
          .getByRole('dialog')
          .first()
          .isVisible()
          .catch(() => false);
        await page.screenshot({
          path: `${OUT}${state.name}-${width}-${theme}.png`,
          fullPage: !overlay,
          animations: 'disabled',
        });
      }
    }
  }
}

const never = () => new Promise<never>(() => {});
const fail500 = (p: Page, glob: string) =>
  p.route(glob, (r) =>
    r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"x"}' }),
  );

let admin: Admin;

test.beforeAll(async () => {
  admin = await superAdmin('pa-c-shots', 'Meera Iyer', 'Admin Desk');
  await clearRevenueSeed();
  await seedRevenue();
});
test.afterAll(async () => {
  await clearRevenueSeed();
  if (admin) await demote(admin.email);
});

test('pa10–pa17 revenue, analytics, monitoring, announcements, AI', async ({ page }) => {
  await signInAdmin(page, admin);
  await shoot(page, [
    { name: 'pa10-revenue', path: '/admin/revenue', widths: WITH_PHONE },
    {
      name: 'pa10-loading',
      path: '/admin/revenue',
      setup: (p) => p.route('**/api/v1/admin/metrics/**', never),
    },
    {
      name: 'pa10-error',
      path: '/admin/revenue',
      setup: (p) => fail500(p, '**/api/v1/admin/metrics/mrr?**'),
    },
    {
      name: 'pa10-acknowledge',
      path: '/admin/revenue',
      act: async (p) => {
        await p.getByRole('button', { name: 'Acknowledge' }).first().click();
        await p.getByRole('dialog').waitFor();
        await p.getByLabel('What you did').fill('Moved Toit back to Pro to match Dodo');
      },
    },
    { name: 'pa11-analytics', path: '/admin/analytics' },
    { name: 'pa11-90-days', path: '/admin/analytics?from=2026-07-13&to=2026-10-10' },
    {
      name: 'pa11-loading',
      path: '/admin/analytics',
      setup: (p) => p.route('**/api/v1/admin/analytics?**', never),
    },
    { name: 'pa12-monitoring', path: '/admin/monitoring' },
    {
      name: 'pa12-health-down',
      path: '/admin/monitoring',
      setup: (p) => fail500(p, '**/api/v1/admin/health'),
    },
    { name: 'pa16-announcements', path: '/admin/announcements' },
    {
      name: 'pa16-new',
      path: '/admin/announcements',
      act: async (p) => {
        await p.getByRole('button', { name: 'New announcement' }).first().click();
        await p.getByRole('dialog').waitFor();
        await p.getByLabel('Title').fill('Kitchen display update this weekend');
        await p
          .getByLabel('Message')
          .fill('Tickets will show modifiers in bold. Nothing to do on your side.');
      },
    },
    {
      name: 'pa16-delete',
      path: '/admin/announcements',
      act: async (p) => {
        await p.getByRole('button', { name: /^Actions for Diwali/ }).click();
        await p.getByRole('menuitem', { name: 'Delete' }).click();
        await p.getByRole('dialog').waitFor();
      },
    },
    { name: 'pa17-ai-providers', path: '/admin/ai' },
  ]);
});
