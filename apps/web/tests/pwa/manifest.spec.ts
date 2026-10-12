import { expect, test, type Page } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import { posOwner } from '../e2e/pos-fixtures';
import { expectNoManifest, registrations, signedInContext, waitForController } from './pwa-support';

// pwa-brief §4.2, §9, PWA-02/-03/-05/-07: the staff manifest, its icons and
// headers; installability checked through Chrome DevTools (Lighthouse 12
// dropped its PWA audits); and no manifest or worker on guest pages.

let host: Owner;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await posOwner('pwa-manifest', 'QA Manifest Cafe');
});

async function installability(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = (await cdp.send('Page.getInstallabilityErrors')) as {
    installabilityErrors: { errorId: string }[];
  };
  const manifest = (await cdp.send('Page.getAppManifest')) as {
    url: string;
    errors: unknown[];
    manifest?: { id?: string; startUrl?: string };
  };
  await cdp.detach();
  return { errors: installabilityErrors.map((e) => e.errorId), manifest };
}

test('GET /manifest.webmanifest: fixed id, runtime name, icons, shortcuts, no-cache', async ({
  request,
}) => {
  const res = await request.get('/manifest.webmanifest');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/manifest+json');
  expect(res.headers()['cache-control']).toBe('no-cache');
  const m = await res.json();
  expect(m.id).toBe('/?app=staff');
  expect(typeof m.name).toBe('string');
  expect(m.name.length).toBeGreaterThan(0);
  expect(m.display).toBe('standalone');
  expect(m.start_url).toBe('/launch?source=pwa');
  expect(m.shortcuts).toHaveLength(3);
  const maskable = m.icons.find(
    (i: { purpose: string; sizes: string }) => i.purpose === 'maskable' && i.sizes === '512x512',
  );
  expect(maskable).toBeTruthy();

  // Every icon decodes to the size it claims (PNG IHDR).
  const icons = [
    ...m.icons,
    ...m.shortcuts.flatMap((s: { icons: { src: string; sizes: string }[] }) => s.icons),
  ] as { src: string; sizes: string }[];
  for (const icon of icons) {
    const png = await request.get(icon.src);
    expect(png.status(), icon.src).toBe(200);
    const buf = await png.body();
    expect(buf.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(`${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`, icon.src).toBe(icon.sizes);
  }
});

test('the worker script and the kill-switch are never cached', async ({ request }) => {
  const sw = await request.get('/service-worker.js');
  expect(sw.status()).toBe(200);
  expect(sw.headers()['cache-control']).toBe('no-cache');
  expect(sw.headers()['service-worker-allowed']).toBe('/');
  const kill = await request.get('/sw.js');
  expect(kill.headers()['cache-control']).toContain('no-store');
  const offline = await request.get('/offline.html');
  expect(offline.headers()['content-type']).toContain('text/html');
  expect(await offline.text()).toContain("You're offline");
});

test('installable on the login page and on a staff page (Chrome DevTools)', async ({ browser }) => {
  const guest = await browser.newContext();
  const login = await guest.newPage();
  await login.goto('/login');
  await expect(login.locator('link[rel="manifest"]')).toHaveCount(1);
  const atLogin = await installability(login);
  expect(atLogin.manifest.errors).toEqual([]);
  expect(atLogin.manifest.url).toContain('/manifest.webmanifest');
  expect(atLogin.errors).toEqual([]);
  // The login page never registers a worker (staff shell only).
  expect(await registrations(login)).toEqual([]);
  await guest.close();

  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await page.goto(`${host.business.base}/dashboard`);
  await waitForController(page);
  const atStaff = await installability(page);
  expect(atStaff.errors).toEqual([]);
  expect(atStaff.manifest.manifest?.id ?? '').toMatch(/\/\?app=staff$/);
  expect(atStaff.manifest.manifest?.startUrl ?? '').toMatch(/\/launch\?source=pwa$/);
  expect((await registrations(page))[0]).toContain('/service-worker.js');
  await context.close();
});

test('guest and public pages: no manifest, no worker, not installable', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  for (const path of [
    `/order/${host.business.slug}/no-such-table`,
    `/order-online/${host.business.slug}`,
    `/display/${host.business.slug}`,
  ]) {
    await page.goto(path);
    await page.waitForLoadState('networkidle').catch(() => {});
    await expectNoManifest(page);
    expect(await registrations(page), path).toEqual([]);
  }
  // No manifest, so the browser has no app to offer here. (Chrome's own
  // "Install page as app" still exists for any page; that isn't ours, and
  // Page.getInstallabilityErrors reports nothing either way since Chrome 141.)
  await page.goto(`/order/${host.business.slug}/no-such-table`);
  const store = await installability(page);
  expect(store.manifest.url).toBe('');
  await context.close();
});

test('a signed-in staff member opening a guest page directly gets no worker from it', async ({
  browser,
}) => {
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await page.goto(`/order-online/${host.business.slug}`);
  await page.waitForLoadState('networkidle').catch(() => {});
  await expectNoManifest(page);
  expect(await registrations(page)).toEqual([]);
  await context.close();
});
