import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import {
  boardHost,
  markReady,
  setBoard,
  takeaway,
  type BoardHost,
} from '../e2e/public-board-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of the public order board and its settings
 * section (public-display-tracking-brief §4, docs/frontend/design/screens/
 * public-board): a 1080p TV in landscape and portrait, a 375 phone, Settings
 * at 1280, light and dark, plus the ready takeover and the stale, offline and
 * maintenance states.
 *
 *   E2E_BASE_URL=http://localhost:5176 E2E_API_URL=http://localhost:3003 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts public-board
 */

const DIR = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/public-board/', import.meta.url),
);

type Theme = 'light' | 'dark';

async function shot(page: Page, name: string): Promise<void> {
  await settle(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${DIR}${name}.png` });
}

async function boardPage(
  browser: Browser,
  b: BoardHost,
  opts: { width: number; height: number; theme: Theme; query?: string; noSocket?: boolean },
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: opts.width, height: opts.height },
    colorScheme: opts.theme,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  if (opts.noSocket) await page.route(/socket\.io/, (r) => r.abort());
  // A TV starts dark (D9); `?theme=light` is how a bright room asks for light.
  const q = opts.query ?? (opts.width >= 768 && opts.theme === 'light' ? '?theme=light' : '');
  await page.goto(`/display/${b.host.business.slug}${q}`);
  await page.getByRole('heading', { name: 'Ready' }).waitFor();
  // Let the overlay controls hide, as they do on an unattended screen.
  await page.mouse.move(0, 0);
  await page.waitForTimeout(5_600);
  return page;
}

test('public board screens', async ({ browser }) => {
  test.setTimeout(1_800_000);
  mkdirSync(DIR, { recursive: true });
  for (const f of readdirSync(DIR)) if (f.endsWith('.png')) rmSync(`${DIR}${f}`);

  const b = await boardHost('shots-board', 'Chai Point');
  await setBoard(b.host, { publicBoard: true, readyWindowMinutes: 30 });
  const orders = [];
  for (let i = 0; i < 13; i++) orders.push(await takeaway(b));
  for (const o of orders.slice(0, 4)) await markReady(b, o);

  // TV, landscape and portrait.
  for (const theme of ['dark', 'light'] as const) {
    const tv = await boardPage(browser, b, { width: 1920, height: 1080, theme });
    await shot(tv, `tv-1920x1080-${theme}`);
    await tv.context().close();

    const portrait = await boardPage(browser, b, { width: 1080, height: 1920, theme });
    await shot(portrait, `tv-portrait-1080x1920-${theme}`);
    await portrait.context().close();

    const phone = await boardPage(browser, b, { width: 375, height: 812, theme });
    await shot(phone, `phone-375-${theme}`);
    await phone.context().close();
  }

  // The ready moment: a 6 s band across Ready (D8).
  {
    const tv = await boardPage(browser, b, { width: 1920, height: 1080, theme: 'dark' });
    await tv.waitForTimeout(1_000);
    await markReady(b, orders[4]!);
    await tv.locator('[data-board-callout]').waitFor({ timeout: 5_000 });
    await tv.screenshot({ path: `${DIR}tv-1920x1080-dark-takeover.png` });
    await tv.context().close();
  }

  // Stale: no successful fetch for 30 s, then for over 2 min (§4.1.6). Real
  // time (the fake clock would also freeze hydration's timers).
  {
    // No socket: the board is on its 10 s poll, and every poll then fails.
    const tv = await boardPage(browser, b, {
      width: 1920,
      height: 1080,
      theme: 'dark',
      noSocket: true,
    });
    await tv.route(/\/api\/v1\/display\/.+\/queue/, (r) => r.abort());
    await tv.getByText(/Reconnecting/).waitFor({ timeout: 45_000 });
    await tv.screenshot({ path: `${DIR}tv-1920x1080-dark-stale.png` });
    await tv.getByText('Order updates are delayed. Please check with the counter.').waitFor({
      timeout: 120_000,
    });
    await tv.mouse.move(0, 0);
    await tv.waitForTimeout(5_600);
    await tv.screenshot({ path: `${DIR}tv-1920x1080-dark-stale-2min.png` });
    await tv.context().close();
  }

  // Offline.
  {
    const tv = await boardPage(browser, b, { width: 1920, height: 1080, theme: 'dark' });
    await tv.context().setOffline(true);
    await tv.waitForTimeout(800);
    await tv.screenshot({ path: `${DIR}tv-1920x1080-dark-offline.png` });
    await tv.context().close();
  }

  // Maintenance (D16): numbers hidden, the board stays put.
  for (const [width, height, theme] of [
    [1920, 1080, 'dark'],
    [375, 812, 'light'],
  ] as const) {
    const page = await boardPage(browser, b, { width, height, theme });
    await page.route(/\/api\/v1\/display\/.+\/queue/, (r) =>
      r.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ statusCode: 503, message: ['Maintenance'], code: 'MAINTENANCE' }),
      }),
    );
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.getByText('Order updates are paused for a few minutes').waitFor();
    await page.screenshot({
      path: `${DIR}${width === 375 ? 'phone-375' : 'tv-1920x1080'}-${theme}-maintenance.png`,
    });
    await page.context().close();
  }

  // Board not found (off, or a wrong address).
  {
    const page = await boardPage(browser, b, {
      width: 1920,
      height: 1080,
      theme: 'dark',
      query: '',
    }).catch(() => null);
    await page?.context().close();
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      reducedMotion: 'reduce',
    });
    const nf = await context.newPage();
    await nf.goto('/display/no-such-board');
    await nf.getByRole('heading', { name: 'Board not found' }).waitFor();
    await nf.mouse.move(0, 0);
    await nf.waitForTimeout(5_600);
    await nf.screenshot({ path: `${DIR}tv-1920x1080-dark-not-found.png` });
    await context.close();
  }

  // Settings › Order board at 1280, light and dark.
  for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      colorScheme: theme,
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    await signIn(page, b.host.email);
    await passConsent(page);
    await page.goto(`${b.host.business.base}/settings/order-board`);
    await page.getByRole('switch', { name: 'Show the order board on a public screen' }).waitFor();
    await page.getByTestId('board-url').waitFor();
    await shot(page, `settings-1280-${theme}`);
    if (theme === 'light') {
      await setBoard(b.host, { publicBoard: false });
      await page.reload();
      await page.getByRole('switch', { name: 'Show the order board on a public screen' }).waitFor();
      await shot(page, 'settings-1280-light-off');
      await setBoard(b.host, { publicBoard: true });
    }
    await context.close();
  }
});
