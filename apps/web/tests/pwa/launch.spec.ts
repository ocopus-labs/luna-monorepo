import { expect, test } from '@playwright/test';
import { createCafe, type Owner } from '../e2e/catalog-fixtures';
import { enableKitchen } from '../e2e/orders-fixtures';
import { teamMember, teamOwner, type TeamMemberFixture } from '../e2e/team-fixtures';
import { PASSWORD } from '../e2e/support';
import { BASE_URL, signedInContext, toasts } from './pwa-support';

// pwa-brief §4.2, PWA-03b: the installed app's start URL and shortcuts.
// Signed out → sign-in and back; each role lands on its home; a surface the
// role can't open falls back with a notice; the device remembers the
// workspace and the kiosk surface; a lost business is never reopened.

let host: Owner;
let staff: TeamMemberFixture;
let manager: TeamMemberFixture;

test.beforeAll(async () => {
  test.setTimeout(600_000);
  host = await teamOwner('pwa-launch', 'QA Launch Kitchen', 'Asha Kulkarni');
  staff = await teamMember(host, 'pwa-launch-staff', 'staff', 'Ravi Shetty');
  manager = await teamMember(host, 'pwa-launch-mgr', 'manager', 'Meera Iyer');
});

const path = (page: { url(): string }) => new URL(page.url()).pathname;

test('signed out: /launch/<surface> goes to sign-in and comes back to it', async ({ page }) => {
  await page.goto('/launch/orders');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Flaunch%2Forders/);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(manager.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(`**${host.business.base}/orders**`);
  expect(path(page)).toBe(`${host.business.base}/orders`);
});

test('each role lands on its home', async ({ browser }) => {
  const s = await signedInContext(browser, staff.email);
  const staffPage = await s.newPage();
  await staffPage.goto('/launch?source=pwa');
  await staffPage.waitForURL(`**${host.business.base}/pos`);
  await s.close();

  const m = await signedInContext(browser, manager.email);
  const managerPage = await m.newPage();
  await managerPage.goto('/launch?source=pwa');
  await managerPage.waitForURL(`**${host.business.base}/dashboard`);
  // `source=pwa` is not carried or stored.
  expect(managerPage.url()).not.toContain('source=');
  await m.close();
});

test('a surface the role cannot open lands on its home with a notice', async ({ browser }) => {
  // The KDS is off for this business, so nobody can open it.
  const s = await signedInContext(browser, staff.email);
  const page = await s.newPage();
  await page.goto('/launch/kds');
  await page.waitForURL(`**${host.business.base}/pos**`);
  await expect(toasts(page).getByText("That screen isn't available to you here")).toBeVisible();
  // The notice is shown once: the query is gone from the address.
  await expect.poll(() => page.url()).not.toContain('notice=');
  await s.close();
});

test('a kitchen tablet reopens the KDS it was on', async ({ browser }) => {
  await enableKitchen(host);
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await page.goto(`${host.business.base}/kitchen-display/orders`);
  await page.waitForLoadState('domcontentloaded');
  const cookies = await context.cookies(BASE_URL);
  const ws = cookies.find((c) => c.name === 'ocopus_last_ws');
  const surface = cookies.find((c) => c.name === 'ocopus_last_surface');
  expect(decodeURIComponent(ws?.value ?? '')).toBe(`${host.business.type}/${host.business.slug}`);
  expect(ws?.httpOnly).toBe(true);
  expect(ws?.sameSite).toBe('Lax');
  expect(surface?.value).toBe('kds');

  await page.goto('/launch');
  await page.waitForURL(`**${host.business.base}/kitchen-display/orders`);

  // Back at the dashboard, the owner's launch goes home again.
  await page.goto(`${host.business.base}/dashboard`);
  await page.goto('/launch');
  await page.waitForURL(`**${host.business.base}/dashboard`);
  await context.close();
});

test('a stale workspace cookie for a business the user lost opens the picker', async ({
  browser,
}) => {
  // Two businesses, so there is no "only one" to fall back to.
  await createCafe(host.call, 'QA Launch Second Cafe');
  const context = await signedInContext(browser, host.email);
  await context.addCookies([
    {
      name: 'ocopus_last_ws',
      value: 'restaurant/a-business-they-never-had',
      url: BASE_URL,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  const page = await context.newPage();
  await page.goto('/launch');
  await page.waitForURL('**/dashboard');
  expect(path(page)).toBe('/dashboard');
  await context.close();
});
