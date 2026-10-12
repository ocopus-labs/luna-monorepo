import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  devices,
  test,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import { posOwner, seedPosMenu } from '../e2e/pos-fixtures';
import { signedInContext, waitForController, waitForShellCache } from '../pwa/pwa-support';
import { SWAP_URL, serve, stop, versionsBuilt } from '../pwa/swap-server';

/**
 * Design-review screenshots of the installable app (pwa-brief §5,
 * docs/frontend/design/screens/pwa): the Install app item in the account
 * menu, the iOS Add to Home Screen sheet, the update toast on the till and
 * /offline.html; 375 and 1280, light and dark. Needs a production build on
 * E2E_BASE_URL and the two versioned builds (`tests/pwa/build-versions.mjs`)
 * for the toast. Run this file alone, by its path:
 *
 *   E2E_BASE_URL=http://localhost:5189 E2E_API_URL=http://localhost:3016 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts \
 *     tests/screens/pwa.shots.ts
 */

const DIR = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/pwa/', import.meta.url),
);
const SIZES = [
  [375, 812],
  [1280, 800],
] as const;
const THEMES = ['light', 'dark'] as const;

let host: Owner;

function viewport(width: number, height: number, theme: 'light' | 'dark'): BrowserContextOptions {
  return {
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: 'reduce',
    serviceWorkers: 'allow',
    ...(width < 768 && { isMobile: true, hasTouch: true }),
  };
}

async function offerInstall(page: Page): Promise<void> {
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: string }>;
    };
    event.prompt = async () => {};
    event.userChoice = Promise.resolve({ outcome: 'dismissed' });
    window.dispatchEvent(event);
  });
}

async function shot(page: Page, name: string, width: number, theme: string): Promise<void> {
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${DIR}${name}-${width}-${theme}.png` });
}

async function each(
  browser: Browser,
  name: string,
  run: (page: Page, width: number) => Promise<void>,
  extra: (width: number) => BrowserContextOptions = () => ({}),
  signedIn = true,
): Promise<void> {
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) {
      const options = { ...viewport(width, height, theme), ...extra(width) };
      const context = signedIn
        ? await signedInContext(browser, host.email, options)
        : await browser.newContext(options);
      const page = await context.newPage();
      await run(page, width);
      await shot(page, name, width, theme);
      await context.close();
    }
  }
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  mkdirSync(DIR, { recursive: true });
  host = await posOwner('pwa-shots', 'Udupi Corner');
  await seedPosMenu(host);
});
test.afterAll(async () => stop());

test('pwa screens', async ({ browser }) => {
  test.setTimeout(1_800_000);

  // The account menu with Install app (Chromium holding a prompt).
  await each(browser, 'install-menu', async (page, width) => {
    await page.goto('/dashboard/notifications');
    await page.waitForLoadState('networkidle').catch(() => {});
    await offerInstall(page);
    if (width < 768) {
      await page
        .getByRole('button', { name: /account menu/ })
        .first()
        .click();
    } else {
      await page
        .getByRole('button', { name: /account menu/ })
        .last()
        .click();
    }
    await page.getByRole('menuitem', { name: 'Install app' }).waitFor();
  });

  // Account › Notifications › This device.
  await each(browser, 'this-device', async (page) => {
    await page.goto('/dashboard/notifications');
    await page.waitForLoadState('networkidle').catch(() => {});
    await offerInstall(page);
    await page.getByTestId('device-app-row').getByRole('button', { name: 'Install' }).waitFor();
  });

  // iOS: the sheet on iPhone, the dialog on iPad.
  await each(
    browser,
    'ios-sheet',
    async (page) => {
      await page.goto('/dashboard/notifications');
      await page.waitForLoadState('networkidle').catch(() => {});
      await page
        .getByTestId('device-app-row')
        .getByRole('button', { name: 'How to install' })
        .click();
      await page.getByRole('dialog', { name: /to your Home Screen/ }).waitFor();
    },
    (width) => ({
      userAgent: width < 768 ? devices['iPhone 15'].userAgent : devices['iPad Pro 11'].userAgent,
    }),
  );

  // The one-time hint on the Orders home (third session on this device).
  await each(
    browser,
    'install-hint',
    async (page) => {
      await page.addInitScript(() =>
        localStorage.setItem('device:staff-sessions', JSON.stringify({ v: 2, at: Date.now() })),
      );
      await page.goto(`${host.business.base}/orders`);
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.getByText(/Install .+ on this device/).waitFor();
    },
    (width) => ({
      userAgent: width < 768 ? devices['iPhone 15'].userAgent : devices['iPad Pro 11'].userAgent,
    }),
  );

  // /offline.html: what a failed staff navigation shows.
  await each(
    browser,
    'offline',
    async (page) => {
      await page.goto('/offline.html');
    },
    () => ({}),
    false,
  );

  // The update toast on the till: top on a phone, bottom right on a desktop.
  if (versionsBuilt()) {
    await each(browser, 'update-toast', async (page) => {
      await serve('pwa-v1');
      await page.goto(`${SWAP_URL}${host.business.base}/pos`);
      await waitForController(page);
      await waitForShellCache(page);
      await serve('pwa-v2');
      await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
      await page.getByText('New version available').waitFor({ timeout: 60_000 });
    });
  }
});
