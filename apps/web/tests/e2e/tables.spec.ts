import { expect, test, type Request } from '@playwright/test';
import { member } from './catalog-fixtures';
import { seedTablesScenario, sessions, tablesOwner, type TablesScenario } from './tables-fixtures';
import { expectNoA11yViolations, settle } from './support';

// PRD 05 §12 for the floor: tables follow the feature, seats render one per
// cover, a reserved table seats its booking, a walk-in seats without an
// order, the layout editor saves a move, STAFF can't edit, QR codes keep
// their URL when created again, and axe.

test.describe.configure({ mode: 'serial' });
const s = sessions();
let scenario: TablesScenario;
let staff: { email: string };

test.beforeAll(async () => {
  test.setTimeout(240_000);
  const host = await tablesOwner('tables-floor');
  scenario = await seedTablesScenario(host);
  staff = await member(host, 'tables-floor-staff', 'staff');
});
test.afterAll(() => s.close());

const floor = (sc: TablesScenario) => `${sc.host.business.base}/tables/layout`;

test('the floor shows areas, statuses in words and one chair per seat', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(floor(scenario));
  await settle(page);
  await expect(page.getByRole('radio', { name: /Ground floor/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^T2, seated/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^T4, seated.*no order yet/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^T7, out of service/ })).toBeVisible();
  const chairs = await page.locator(`[data-table-id="${scenario.tables.T4}"] rect[rx="7"]`).count();
  expect(chairs).toBe(6);
  await expectNoA11yViolations(page);
});

test('selecting a seated table opens its order with server totals', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.goto(floor(scenario));
  await page.getByRole('button', { name: /^T2, seated/ }).click();
  const panel = page.getByRole('complementary', { name: 'Table details' });
  await expect(panel.getByText('Paneer tikka')).toBeVisible();
  await expect(panel.getByText('Total', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: /^Take payment ₹/ })).toBeVisible();
});

test('seat a walk-in on a free table: seated with no order', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.goto(floor(scenario));
  await page.getByRole('button', { name: /^T3, free/ }).click();
  await page.getByRole('button', { name: 'Seat walk-in' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Seat', exact: true }).click();
  await expect(page.getByRole('button', { name: /^T3, seated.*no order yet/ })).toBeVisible({ timeout: 15_000 });
});

test('seat a booked table: the booking becomes seated', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.goto(floor(scenario));
  await page.getByRole('button', { name: /^T6, booked/ }).click();
  await page.getByRole('button', { name: /^Seat Priya/ }).click();
  await expect(page.getByRole('button', { name: /^T6, seated/ })).toBeVisible({ timeout: 15_000 });
  const r = await scenario.host.call<{ reservation?: { status: string }; status?: string }>(
    'GET',
    `/api/v1/business/${scenario.host.business.id}/reservations/${scenario.reservations.priya}`,
  );
  expect((r.reservation ?? r).status).toBe('seated');
});

test('the layout editor saves a keyboard move in one save', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.goto(floor(scenario));
  await page.getByRole('button', { name: 'Edit layout' }).click();
  const editor = page.getByRole('region', { name: 'Floor plan editor' });
  await expect(editor).toBeVisible();
  const writes: Request[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET' && /\/(tables|floor-areas)\b/.test(r.url())) writes.push(r);
  });
  await editor.getByRole('button', { name: /^T1,/ }).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(editor.getByText('Unsaved changes')).toBeVisible();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor.getByRole('status')).toHaveText(/Saved/);
  expect(writes.length).toBe(1);
  await editor.getByRole('button', { name: 'Done' }).click();
  await page.reload();
  const table = await scenario.host.call<{ table?: { position: { x: number } }; position?: { x: number } }>(
    'GET',
    `/api/v1/business/${scenario.host.business.id}/tables/${scenario.tables.T1}`,
  );
  expect((table.table ?? table).position!.x).toBe(420);
});

test('STAFF see the floor but no Edit layout', async ({ browser }) => {
  const page = await s.page(browser, staff.email);
  await page.goto(floor(scenario));
  await expect(page.getByRole('button', { name: /^T2, seated/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit layout' })).toHaveCount(0);
});

test('QR: Create missing twice keeps every URL', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.goto(`${scenario.host.business.base}/tables/qr`);
  const create = page.getByRole('button', { name: /^Create missing/ });
  await settle(page);
  // The button reads "Creating…" while the request runs, so wait for the response, not the button.
  const done = page.waitForResponse((r) => r.url().endsWith('/qr/tables/all') && r.request().method() === 'POST');
  await create.click();
  expect((await done).ok()).toBe(true);
  await expect(page.getByRole('button', { name: /^(Create missing|Creating)/ })).toHaveCount(0, { timeout: 15_000 });
  const before = await scenario.host.call<{ tables?: { id: string; qrCode?: { url: string } }[] }>('GET', `/api/v1/business/${scenario.host.business.id}/tables`);
  await scenario.host.call('POST', `/api/v1/business/${scenario.host.business.id}/qr/tables/all`);
  const after = await scenario.host.call<{ tables?: { id: string; qrCode?: { url: string } }[] }>('GET', `/api/v1/business/${scenario.host.business.id}/tables`);
  const urls = (r: typeof before) => Object.fromEntries((r.tables ?? (r as unknown as { id: string; qrCode?: { url: string } }[])).map((t) => [t.id, t.qrCode?.url]));
  expect(urls(after)).toEqual(urls(before));
  await expectNoA11yViolations(page);
});

test('the print sheet escapes table names', async ({ browser }) => {
  const host = scenario.host;
  await host.call('POST', `/api/v1/business/${host.business.id}/tables`, { tableNumber: 'X9', displayName: '<b>x</b>', capacity: 2, position: { x: 1000, y: 700, section: 'Terrace' } });
  await host.call('POST', `/api/v1/business/${host.business.id}/qr/tables/all`);
  const page = await s.page(browser, host.email);
  await page.goto(`${host.business.base}/tables/qr/print?layout=sticker`);
  await expect(page.getByText('<b>x</b>', { exact: true }).first()).toBeVisible();
  expect(await page.locator('section b').count()).toBe(0);
});

test('with tables off the floor says so', async ({ browser }) => {
  const host = await tablesOwner('tables-off', 'QA Off Cafe');
  await host.call('POST', `/api/v1/business/${host.business.id}/features/disable`, { featureKey: 'tables' }).catch(() => {});
  const page = await s.page(browser, host.email);
  await page.goto(`${host.business.base}/tables/layout`);
  await expect(page.getByText('Tables are turned off')).toBeVisible();
});
