import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import {
  closeLongAgo,
  endedLongAgo,
  joinWaitlist,
  moveTo,
  onlineTakeaway,
  trackerStore,
  waitlistAction,
} from '../e2e/public-trackers-fixtures';
import { routeFood } from '../e2e/store-fixtures';
import { tablesOwner } from '../e2e/tables-fixtures';

/**
 * Design-review screenshots of the customer trackers (public-display-tracking-
 * brief §5, docs/frontend/design/screens/public-trackers): the order tracker
 * preparing, ready, completed, offline and expired, and the waitlist tracker
 * in line, next, table ready, seated, ended and expired; 375 and 1280, light
 * and dark. Writes only into its own folder. Run this file alone, by its
 * path: Playwright matches a bare filter such as `public-trackers` against
 * the whole absolute path, so inside a worktree named `public-trackers-*` it
 * would run (and regenerate) every other domain's screens too.
 *
 *   E2E_BASE_URL=http://localhost:5176 E2E_API_URL=http://localhost:3003 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts \
 *     tests/screens/public-trackers.shots.ts
 */

const DIR = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/public-trackers/', import.meta.url),
);
const SIZES = [
  [375, 812],
  [1280, 800],
] as const;
const THEMES = ['light', 'dark'] as const;

async function open(
  browser: Browser,
  url: string,
  width: number,
  height: number,
  theme: 'light' | 'dark',
) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: 'reduce',
    ...(width < 768 && { isMobile: true, hasTouch: true }),
  });
  const page = await context.newPage();
  await routeFood(page);
  await page.goto(url);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  return page;
}

async function shoot(
  browser: Browser,
  name: string,
  url: string,
  act?: (page: Page) => Promise<void>,
): Promise<void> {
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) {
      const page = await open(browser, url, width, height, theme);
      await act?.(page);
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${DIR}${name}-${width}-${theme}.png` });
      await page.context().close();
    }
  }
}

test('public tracker screens', async ({ browser }) => {
  test.setTimeout(1_800_000);
  mkdirSync(DIR, { recursive: true });
  // Only this folder: other domains' screens are never touched.
  for (const f of readdirSync(DIR)) if (f.endsWith('.png')) rmSync(`${DIR}${f}`);

  // ── Order tracker (takeaway, pay at pickup) ──
  const store = await trackerStore(`shots-trackers-${Date.now()}`, 'Chai Point');
  const order = await onlineTakeaway(store);
  const track = `/order/track/${order.trackingToken}`;

  await moveTo(store.host, order, 'preparing');
  await shoot(browser, 'order-preparing', track);
  await shoot(browser, 'order-offline', track, async (page) => {
    await page.context().setOffline(true);
    await page.getByText('You’re offline').waitFor();
  });

  await moveTo(store.host, order, 'ready');
  await shoot(browser, 'order-ready', track);

  await moveTo(store.host, order, 'completed');
  await shoot(browser, 'order-completed', track);

  await closeLongAgo(order);
  await shoot(browser, 'order-expired', track);

  // ── Waitlist tracker ──
  const host = await tablesOwner(`shots-trackers-wl-${Date.now()}`, 'Chai Point');
  const first = await joinWaitlist(host, 'Kapoor family', 6);
  const notified = await joinWaitlist(host, 'Sana K.', 2);
  const third = await joinWaitlist(host, 'Ravi Kumar', 4);
  const seated = await joinWaitlist(host, 'Meera', 2);
  const ended = await joinWaitlist(host, 'Arjun', 3);
  const expired = await joinWaitlist(host, 'Leela', 2);

  await shoot(browser, 'waitlist-in-line', `/waitlist/track/${third.trackingToken}`);
  await shoot(browser, 'waitlist-next', `/waitlist/track/${first.trackingToken}`);
  await waitlistAction(host, notified, 'notify');
  await shoot(browser, 'waitlist-table-ready', `/waitlist/track/${notified.trackingToken}`);
  await waitlistAction(host, seated, 'seat');
  await shoot(browser, 'waitlist-seated', `/waitlist/track/${seated.trackingToken}`);
  await waitlistAction(host, ended, 'cancel');
  await shoot(browser, 'waitlist-ended', `/waitlist/track/${ended.trackingToken}`);
  await waitlistAction(host, expired, 'cancel');
  await endedLongAgo(expired);
  await shoot(browser, 'waitlist-expired', `/waitlist/track/${expired.trackingToken}`);
});
