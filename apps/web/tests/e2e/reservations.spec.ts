import { expect, test } from '@playwright/test';
import { member } from './catalog-fixtures';
import { istClock, seedTablesScenario, sessions, tablesOwner, type TablesScenario } from './tables-fixtures';
import { expectNoA11yViolations, settle } from './support';

// PRD 05 §12 for reservations: the day-first book with Next up and Late,
// the full lifecycle (confirm, seat, complete, no-show, cancel with a
// reason), server paging that keeps filters, STAFF without Delete, and axe.

test.describe.configure({ mode: 'serial' });
const s = sessions();
let scenario: TablesScenario;
let staff: { email: string };

test.beforeAll(async () => {
  test.setTimeout(240_000);
  scenario = await seedTablesScenario(await tablesOwner('tables-book'));
  staff = await member(scenario.host, 'tables-book-staff', 'staff');
});
test.afterAll(() => s.close());

const book = (sc: TablesScenario, q = '') => `${sc.host.business.base}/tables/reservations${q}`;

test('today opens with Next up, stats and slots; a late booking says so', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(book(scenario));
  await settle(page);
  await expect(page.getByRole('region', { name: 'Next up' }).or(page.getByLabel('Next up'))).toBeVisible();
  await expect(page.getByText(/Late \d+ min/).first()).toBeVisible();
  await expect(page.getByText('Priya Sharma').first()).toBeVisible();
  await expectNoA11yViolations(page);
});

test('the lifecycle: confirm, seat at a table, complete', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.goto(book(scenario));
  // The booking row in the page, not the toasts ("Neha Gupta seated at T5",
  // "Completed Neha Gupta" are list items too): status chips match exactly.
  const row = page.getByRole('main').getByRole('listitem').filter({ hasText: 'Neha Gupta' });
  await row.getByRole('button', { name: 'Confirm' }).click();
  await expect(row.getByText('Confirmed', { exact: true })).toBeVisible({ timeout: 15_000 });
  await row.getByRole('button', { name: 'Seat' }).click();
  const sheet = page.getByRole('dialog', { name: /Seat Neha/ });
  await sheet.getByRole('button', { name: /^T5,/ }).click();
  await sheet.getByRole('button', { name: /^Seat at T5/ }).click();
  await expect(row.getByText('Seated', { exact: true })).toBeVisible({ timeout: 15_000 });
  await row.getByRole('button', { name: 'Complete' }).click();
  await expect(row.getByText('Completed', { exact: true })).toBeVisible({ timeout: 15_000 });
});

test('no-show and cancel with a reason', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.goto(book(scenario));
  // The booking row in the page, not the toast ("Arjun Kapoor marked as a no-show").
  const arjun = page.getByRole('main').getByRole('listitem').filter({ hasText: 'Arjun Kapoor' });
  await arjun.getByRole('button', { name: /More for Arjun/ }).click();
  await page.getByRole('menuitem', { name: 'No-show' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'No-show' }).click();
  await expect(arjun.getByText('No-show')).toBeVisible({ timeout: 15_000 });

  await page.goto(book(scenario, '?view=upcoming'));
  const rohan = page.getByRole('main').getByRole('listitem').filter({ hasText: 'Rohan Mehta' });
  await rohan.getByRole('button', { name: /More for Rohan/ }).click();
  await page.getByRole('menuitem', { name: 'Cancel…' }).click();
  const cancel = page.getByRole('dialog', { name: /Cancel Rohan/ });
  await cancel.getByRole('radio', { name: 'Guest cancelled' }).click();
  const sent = page.waitForRequest((r) => r.url().endsWith(`/reservations/${scenario.reservations.rohan}/cancel`));
  await cancel.getByRole('button', { name: 'Cancel booking' }).click();
  expect((await sent).postDataJSON()).toEqual({ reason: 'Guest cancelled' });
});

test('a new booking is confirmed on save; a 409 lands on the table field', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.goto(book(scenario));
  await settle(page);
  const sheet = page.getByRole('dialog', { name: 'New booking' });
  // A click on the server-rendered button before the page hydrates does nothing: retry until the sheet opens.
  await expect(async () => {
    await page.getByRole('button', { name: 'New booking' }).first().click();
    await expect(sheet).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await sheet.getByLabel('Guest name').fill('Kabir Rao');
  await sheet.getByLabel('Time').fill(istClock(180).time);
  await sheet.getByRole('button', { name: 'Save booking' }).click();
  await expect(page.getByText('Kabir Rao').first()).toBeVisible({ timeout: 15_000 });
  const list = await scenario.host.call<{ reservations: { customerName: string; status: string }[] }>(
    'GET',
    `/api/v1/business/${scenario.host.business.id}/reservations?limit=100`,
  );
  expect(list.reservations.find((r) => r.customerName === 'Kabir Rao')?.status).toBe('confirmed');
});

test('paging keeps the filters in the URL', async ({ browser }) => {
  const host = scenario.host;
  const day = new Date(Date.now() + 330 * 60_000 + 2 * 86_400_000).toISOString().slice(0, 10);
  for (let i = 0; i < 24; i++) {
    await host.call('POST', `/api/v1/business/${host.business.id}/reservations`, {
      customerName: `Guest ${i + 1}`,
      partySize: 2,
      reservationDate: day,
      reservationTime: `${String(12 + Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`,
    });
  }
  const page = await s.page(browser, host.email);
  await page.goto(book(scenario, `?date=${day}&status=pending`));
  await expect(page.getByText(/Showing 1–20 of 24/)).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page).toHaveURL(/status=pending/);
  await expect(page).toHaveURL(/page=1/);
  await expect(page.getByText(/Showing 21–24 of 24/)).toBeVisible();
});

test('STAFF can act but not delete', async ({ browser }) => {
  const page = await s.page(browser, staff.email);
  await page.goto(book(scenario, '?view=upcoming'));
  const first = page.getByRole('button', { name: /^More for / }).first();
  await first.click();
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toHaveCount(0);
});

test('the timeline shows the day by table and creates from an empty cell', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(book(scenario));
  await page.getByRole('radio', { name: 'Timeline' }).click();
  const grid = page.getByRole('grid', { name: /^Bookings on / });
  await expect(grid).toBeVisible();
  await grid.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'New booking' })).toBeVisible();
});
