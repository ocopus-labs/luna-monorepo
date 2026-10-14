import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { apiSession, member, setFeature } from '../e2e/catalog-fixtures';
import { storeOwner, type StoreSeed } from '../e2e/store-fixtures';
import { PASSWORD, settle } from '../e2e/support';

/**
 * NAT-06 in a browser, on the SPA build (the artefact the Android app embeds):
 *
 * - Settings › Devices: the pairing QR is a `https://<app host>/pair/<code>`
 *   link (the API's first FRONTEND_URL), with the bare code beside it;
 * - the device's `/pair` screen takes a pasted pairing link;
 * - the dedicated-device guide as it reads outside the app.
 *
 * The kiosk itself (pinning, keep awake, PIN exit, boot start) needs the
 * Android plugin, so it's checked on the emulator, not here. Writes
 * `nat06-seed.json` (NAT06_DATA_DIR, default the OS temp dir) for that run: a business with the kitchen display
 * on and a manager whose till PIN is 2580.
 *
 *   FRONTEND_URL=https://app.example.in,http://localhost:5196 on the API
 *   PUBLIC_API_BASE=http://localhost:3060 pnpm --filter web build:spa
 *   E2E_SPA_URL=http://localhost:5197 E2E_BASE_URL=http://localhost:5196 E2E_API_URL=http://localhost:3060 \
 *     APP_LINK_ORIGIN=https://app.example.in \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts nat06-kiosk.shots.ts
 */

const SPA = (process.env.E2E_SPA_URL ?? 'http://localhost:5174').replace(/\/$/, '');
const APP_LINK_ORIGIN = (process.env.APP_LINK_ORIGIN ?? 'https://app.example.in').replace(
  /\/$/,
  '',
);
const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/nat-06/', import.meta.url),
);
const MANAGER_PIN = '2580';
/** Seed and pairing data for the emulator run; never committed. */
const DATA = (process.env.NAT06_DATA_DIR ?? tmpdir()).replace(/[\\/]$/, '');

let seed: StoreSeed;

async function signInHere(page: Page, email: string) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  seed = await storeOwner(`nat06-${Date.now()}`, 'Tandoor House');
  await setFeature(seed.host, 'kds', true);
  const manager = await member(seed.host, 'nat06-mgr', 'manager');
  const call = await apiSession(manager.email);
  const biz = `/api/v1/business/${seed.host.business.id}`;
  await call('PUT', `${biz}/manager-pin`, { pin: MANAGER_PIN });
  const { approvers } = await call<{ approvers: { memberId: string; name: string }[] }>(
    'GET',
    `${biz}/manager-pin/approvers`,
  );
  writeFileSync(
    `${DATA}/nat06-seed.json`,
    JSON.stringify(
      {
        owner: seed.host.email,
        manager: manager.email,
        managerName: manager.name,
        approvers,
        businessId: seed.host.business.id,
        base: seed.host.business.base,
      },
      null,
      2,
    ),
  );
});

test('the Settings › Devices pairing QR is a /pair link, with the code beside it', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto(`${SPA}/login`);
  await signInHere(page, seed.host.email);
  await page.goto(`${SPA}${seed.host.business.base}/settings/devices`);
  await page.getByRole('button', { name: 'Pair a device' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Pair a device' });
  await dialog.getByText('Kitchen screen', { exact: true }).click();
  const created = page.waitForResponse(
    (r) => r.url().endsWith('/devices/pair') && r.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: 'Get a code' }).click();
  const body = (await (await created).json()) as { code: string; qrValue: string };
  expect(body.qrValue).toBe(`${APP_LINK_ORIGIN}/pair/${body.code}`);
  const shown = page.getByRole('dialog', { name: 'Enter this code on the device' });
  await expect(shown.getByText(body.code, { exact: true })).toBeVisible();
  await settle(page);
  await shown.screenshot({ path: `${OUT}01-pair-qr-link-1280-light.png` });
  writeFileSync(`${DATA}/nat06-pair-qr-link.json`, JSON.stringify(body, null, 2));
  await context.close();
});

test('the device /pair screen takes a pasted pairing link', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 768, height: 1024 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto(`${SPA}/pair`);
  const input = page.getByLabel('Pairing code');
  await input.fill(`${APP_LINK_ORIGIN}/pair/WXYZ-2345`);
  await expect(input).toHaveValue('WXYZ-2345');
  await input.fill('https://app.example.in/invite/abc');
  await expect(input).toHaveValue('');
  await input.fill(`${APP_LINK_ORIGIN}/pair/WXYZ-2345`);
  await settle(page);
  await page.screenshot({ path: `${OUT}02-pair-pasted-link-768-light.png` });
  await context.close();
});

test('the dedicated-device guide reads as instructions outside the app', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto(`${SPA}/login`);
  await signInHere(page, seed.host.email);
  await page.goto(`${SPA}/dashboard/device/dedicated`);
  await expect(page.getByRole('heading', { name: 'Set up a dedicated device' })).toBeVisible();
  await expect(page.getByText('Open this guide in the app on that device')).toBeVisible();
  await settle(page);
  await page.screenshot({ path: `${OUT}03-dedicated-guide-web-1280-light.png`, fullPage: true });
  await context.close();
});
