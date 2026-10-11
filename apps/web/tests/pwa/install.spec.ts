import { devices, expect, test, type Page } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import { posOwner } from '../e2e/pos-fixtures';
import { expectNoA11yViolations } from '../e2e/support';
import { signedInContext, toasts } from './pwa-support';

// pwa-brief §5.1, §5.3, D-A6, PWA-10: install is offered from the account
// menu, from Account › Notifications › This device, and once as an inline
// hint after the third staff session. iOS gets the Add to Home Screen sheet.
// Never a modal on its own, never on a kiosk board.

let host: Owner;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await posOwner('pwa-install', 'QA Install Cafe');
});

/**
 * Chromium only fires `beforeinstallprompt` after its engagement heuristic,
 * which a test never meets. Fire the same event the browser would, with a
 * prompt that records the call and accepts.
 */
async function offerInstall(page: Page): Promise<void> {
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: string }>;
    };
    event.prompt = async () => {
      (window as unknown as { __prompted: number }).__prompted =
        ((window as unknown as { __prompted?: number }).__prompted ?? 0) + 1;
    };
    event.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(event);
  });
}

async function openAccountMenu(page: Page) {
  await page
    .getByRole('button', { name: /account menu/ })
    .first()
    .click();
  return page.getByRole('menu');
}

test('Chromium: Install app in the account menu opens the browser prompt', async ({ browser }) => {
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await page.goto('/dashboard/settings');
  await page.waitForLoadState('networkidle').catch(() => {});

  // No prompt held: no item (a desktop browser that can't install).
  let menu = await openAccountMenu(page);
  await expect(menu.getByRole('menuitem', { name: 'Install app' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await offerInstall(page);
  menu = await openAccountMenu(page);
  await menu.getByRole('menuitem', { name: 'Install app' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __prompted?: number }).__prompted))
    .toBe(1);
  await expect(toasts(page).getByText('Installed')).toBeVisible();
  // A prompt event is good once: the item goes away.
  menu = await openAccountMenu(page);
  await expect(menu.getByRole('menuitem', { name: 'Install app' })).toHaveCount(0);
  await context.close();
});

test('installed (standalone): no install item anywhere', async ({ browser }) => {
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q: string) =>
      q.includes('display-mode: standalone')
        ? ({
            matches: true,
            media: q,
            addEventListener() {},
            removeEventListener() {},
          } as unknown as MediaQueryList)
        : real(q);
  });
  await page.goto('/dashboard/notifications');
  await offerInstall(page);
  const row = page.getByTestId('device-app-row');
  await expect(row.getByText('Installed', { exact: true })).toBeVisible();
  await expect(row.getByRole('button')).toHaveCount(0);
  const menu = await openAccountMenu(page);
  await expect(menu.getByRole('menuitem', { name: /Install app|Add to Home Screen/ })).toHaveCount(
    0,
  );
  await context.close();
});

test('Account › Notifications › This device: the App row installs', async ({ browser }) => {
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await page.goto('/dashboard/notifications');
  const section = page.getByRole('region', { name: 'This device' });
  await expect(section).toBeVisible();
  const row = page.getByTestId('device-app-row');
  await expect(row).toContainText("This browser can't install apps");
  await offerInstall(page);
  await row.getByRole('button', { name: 'Install' }).click();
  await expect(toasts(page).getByText('Installed')).toBeVisible();
  await expectNoA11yViolations(page);
  await context.close();
});

test.describe('iPhone Safari', () => {
  test('the menu offers Add to Home Screen and opens the steps sheet', async ({ browser }) => {
    const context = await signedInContext(browser, host.email, { ...devices['iPhone 15'] });
    const page = await context.newPage();
    await page.goto('/dashboard/notifications');
    await page.waitForLoadState('networkidle').catch(() => {});
    const row = page.getByTestId('device-app-row');
    await row.getByRole('button', { name: 'How to install' }).click();
    const sheet = page.getByRole('dialog', { name: /to your Home Screen/ });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText('Add to Home Screen')).toBeVisible();
    await expect(sheet.getByText(/sign in again/)).toBeVisible();
    await expectNoA11yViolations(page);
    await sheet.getByRole('button', { name: 'Done' }).click();
    await expect(sheet).toHaveCount(0);

    const menu = await openAccountMenu(page);
    await menu.getByRole('menuitem', { name: 'Add to Home Screen' }).click();
    await expect(page.getByRole('dialog', { name: /to your Home Screen/ })).toBeVisible();
    await context.close();
  });

  test('another iOS browser is told to open the page in Safari first', async ({ browser }) => {
    const context = await signedInContext(browser, host.email, {
      ...devices['iPhone 15'],
      userAgent: devices['iPhone 15'].userAgent.replace('Version/', 'CriOS/138.0 Version/'),
    });
    const page = await context.newPage();
    await page.goto('/dashboard/notifications');
    await page
      .getByTestId('device-app-row')
      .getByRole('button', { name: 'How to install' })
      .click();
    const sheet = page.getByRole('dialog', { name: /to your Home Screen/ });
    await expect(sheet.getByText(/in Safari/).first()).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Copy link' })).toBeVisible();
    await context.close();
  });
});

test('the one-time hint: from the third staff session, on the Orders home, dismissed for good', async ({
  browser,
}) => {
  const context = await signedInContext(browser, host.email, { ...devices['iPhone 15'] });
  const orders = `${host.business.base}/orders`;
  const hint = (page: Page) => page.getByText(/Install .+ on this device/);

  // Sessions one and two: nothing.
  for (let session = 1; session <= 2; session++) {
    const page = await context.newPage();
    await page.goto(orders);
    await page.waitForLoadState('networkidle').catch(() => {});
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(hint(page)).toHaveCount(0);
    await page.close();
  }

  // The third: an inline note, not a dialog.
  const page = await context.newPage();
  await page.goto(orders);
  await expect(hint(page)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Not on other tabs of Orders, and never on the kitchen boards.
  await page.getByRole('link', { name: /^Open/ }).first().click();
  await expect(hint(page)).toHaveCount(0);
  await page.goto(orders);
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(hint(page)).toHaveCount(0);

  // Dismissed on this device, also in a new session.
  const later = await context.newPage();
  await later.goto(orders);
  await later.waitForLoadState('networkidle').catch(() => {});
  await expect(later.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(hint(later)).toHaveCount(0);
  const stored = await later.evaluate(() =>
    localStorage.getItem('device:install-hint-dismissed-at'),
  );
  expect(stored).toBeTruthy();
  await context.close();
});
