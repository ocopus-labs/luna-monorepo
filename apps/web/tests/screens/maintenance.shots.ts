import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { restaurantOwner } from '../e2e/orders-fixtures';
import { passConsent, signIn } from '../e2e/support';

/**
 * Design-review screenshots of maintenance end to end (public-display-
 * tracking-brief §6, docs/frontend/design/screens/maintenance): the
 * `/maintenance` page while checking, overrunning and recovered, the
 * staff-only planned-maintenance notice and a platform announcement in the
 * tenant shell; 375 and 1280, light and dark.
 *
 * Maintenance is never switched on in the shared dev database. The web
 * server runs against a small local proxy in front of the API that answers
 * `GET /api/v1/maintenance` (and 503s the rest while "on") from a state set
 * with `POST <MAINTENANCE_MOCK>/__mock/maintenance`; the announcement is
 * routed in the browser. Run this file alone, by its path:
 *
 *   MAINTENANCE_MOCK=http://localhost:3013 E2E_BASE_URL=http://localhost:5176 \
 *     E2E_API_URL=http://localhost:3003 pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts tests/screens/maintenance.shots.ts
 */

const DIR = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/maintenance/', import.meta.url),
);
const MOCK = process.env.MAINTENANCE_MOCK ?? 'http://localhost:3013';
const SIZES = [
  [375, 812],
  [1280, 800],
] as const;
const THEMES = ['light', 'dark'] as const;

async function mock(state: Record<string, unknown> | null): Promise<void> {
  const res = await fetch(`${MOCK}/__mock/maintenance`, {
    method: 'POST',
    body: state ? JSON.stringify(state) : '',
  });
  if (!res.ok) throw new Error(`mock ${res.status}`);
}

const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

async function open(
  browser: Browser,
  width: number,
  height: number,
  theme: 'light' | 'dark',
  extra: BrowserContextOptions = {},
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: 'reduce',
    ...(width < 768 && { isMobile: true, hasTouch: true }),
    ...extra,
  });
  return context.newPage();
}

async function each(
  browser: Browser,
  name: string,
  run: (page: Page) => Promise<void>,
  extra: BrowserContextOptions = {},
): Promise<void> {
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) {
      const page = await open(browser, width, height, theme, extra);
      await run(page);
      await page.screenshot({ path: `${DIR}${name}-${width}-${theme}.png` });
      await page.context().close();
    }
  }
}

test('maintenance screens', async ({ browser }) => {
  test.setTimeout(1_200_000);
  mkdirSync(DIR, { recursive: true });
  for (const f of readdirSync(DIR)) if (f.endsWith('.png')) rmSync(`${DIR}${f}`);

  const back = '/maintenance?returnTo=%2Forder-online%2Fchai-point';
  try {
    // ── The page ──
    await mock({
      on: true,
      message: null,
      until: inMinutes(40),
      startsAt: null,
    });
    await each(browser, 'page-checking', async (page) => {
      await page.goto(back);
      await page.getByTestId('last-checked').waitFor();
    });

    await mock({
      on: true,
      message: 'We’re upgrading our servers. Orders already placed are safe.',
      until: inMinutes(-12),
      startsAt: null,
    });
    await each(browser, 'page-overrun', async (page) => {
      await page.goto(back);
      await page.getByText('Taking a little longer than expected').waitFor();
    });

    await each(browser, 'page-recovered', async (page) => {
      await mock({ on: true, message: null, until: inMinutes(5), startsAt: null });
      await page.goto(back);
      await page.getByTestId('last-checked').waitFor();
      await mock({ on: false, message: null, until: null, startsAt: null });
      await page.getByRole('button', { name: 'Check again' }).click();
      // Shot inside the 3 s countdown, before it returns.
      await page.getByRole('heading', { name: 'We’re back' }).waitFor();
    });

    // ── Tenant shell notices (staff) ──
    await mock({ on: false, message: null, until: null, startsAt: null });
    const host = await restaurantOwner(`shots-maint-${Date.now()}`, 'Chai Point');
    const signedIn = await browser.newContext();
    const login = await signedIn.newPage();
    await signIn(login, host.email);
    await passConsent(login);
    const storageState = await signedIn.storageState();
    await signedIn.close();
    const dashboard = `${host.business.base}/dashboard`;

    // 2:00–2:30 am IST tonight, as an admin would schedule it.
    const start = new Date();
    start.setUTCHours(20, 30, 0, 0);
    if (start.getTime() < Date.now() + 60 * 60_000) start.setUTCDate(start.getUTCDate() + 1);
    await mock({
      on: false,
      message: null,
      startsAt: start.toISOString(),
      until: new Date(start.getTime() + 30 * 60_000).toISOString(),
    });
    await each(
      browser,
      'staff-planned-banner',
      async (page) => {
        await page.route('**/api/v1/announcements/active', (r) =>
          r.fulfill({ json: { announcements: [] } }),
        );
        await page.goto(dashboard);
        await page.getByRole('region', { name: 'Planned maintenance' }).waitFor();
        await page.waitForLoadState('networkidle').catch(() => undefined);
      },
      { storageState },
    );

    await mock({ on: false, message: null, until: null, startsAt: null });
    await each(
      browser,
      'announcement-banner',
      async (page) => {
        await page.route('**/api/v1/announcements/active', (r) =>
          r.fulfill({
            json: {
              announcements: [
                {
                  id: 'shots-ann-1',
                  title: 'GST invoice numbering is now per outlet',
                  content:
                    'New invoices from 1 November follow each outlet’s own series. Past invoices keep their numbers.',
                  type: 'info',
                  isPinned: false,
                  publishAt: null,
                  expiresAt: null,
                  createdAt: new Date().toISOString(),
                },
              ],
            },
          }),
        );
        await page.route('**/api/v1/announcements/*/dismiss', (r) => r.fulfill({ json: {} }));
        await page.goto(dashboard);
        await page.getByRole('region', { name: 'Announcement' }).waitFor();
        await page.waitForLoadState('networkidle').catch(() => undefined);
      },
      { storageState },
    );
  } finally {
    await mock(null);
  }
});
