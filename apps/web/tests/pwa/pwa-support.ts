import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { passConsent, signIn } from '../e2e/support';

/** Shared helpers for the PWA specs (pwa-brief §9). */

export const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5189';

/** Wait until a service worker controls the page (first install claims it). */
export async function waitForController(page: Page): Promise<void> {
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, null, {
    timeout: 60_000,
  });
}

/** Wait until the active worker has finished installing its precache. */
export async function waitForShellCache(page: Page): Promise<string> {
  const handle = await page.waitForFunction(
    async () => {
      const keys = await caches.keys();
      return keys.find((k) => k.startsWith('ocopus-shell-')) ?? null;
    },
    null,
    { timeout: 60_000, polling: 500 },
  );
  return (await handle.jsonValue()) as string;
}

export async function registrations(page: Page): Promise<string[]> {
  return page.evaluate(async () =>
    (await navigator.serviceWorker.getRegistrations()).map(
      (r) => (r.active ?? r.waiting ?? r.installing)?.scriptURL ?? '',
    ),
  );
}

/**
 * Sign in once per user per file (Better Auth rate-limits sign-ins per IP)
 * and hand back the cookies as a storage state, so each test can start a
 * fresh context, with no worker yet, already signed in.
 */
const states = new Map<string, Awaited<ReturnType<BrowserContext['storageState']>>>();
export async function signedInContext(
  browser: Browser,
  email: string,
  options: Parameters<Browser['newContext']>[0] = {},
): Promise<BrowserContext> {
  let state = states.get(email);
  if (!state) {
    const context = await browser.newContext({ baseURL: BASE_URL });
    const page = await context.newPage();
    for (let attempt = 0; ; attempt++) {
      try {
        await signIn(page, email);
        break;
      } catch (error) {
        if (attempt >= 6) throw error;
        await page.waitForTimeout(20_000);
      }
    }
    await passConsent(page);
    // Only the cookies: device keys (session counts, dismissals) start clean.
    state = { cookies: (await context.storageState()).cookies, origins: [] };
    states.set(email, state);
    await context.close();
  }
  return browser.newContext({ baseURL: BASE_URL, storageState: state, ...options });
}

/** The visible toast region (packages/ui Toaster). */
export function toasts(page: Page) {
  return page.getByRole('region', { name: 'Notifications' });
}

export async function expectNoManifest(page: Page): Promise<void> {
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(0);
}
