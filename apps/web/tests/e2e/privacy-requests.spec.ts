import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { customersFixture, type CustomersFixture } from './customers-fixtures';
import { expectNoA11yViolations, passConsent, settle, signIn } from './support';

/**
 * Settings › Privacy requests, the business side of the guest DSR ledger
 * (UI-4e): a first run explains how guests reach you; once requests exist the
 * header counts the open ones, rows show the kind and the reference (never a
 * contact detail), the reference search narrows the list and a miss offers
 * Clear; STAFF can't read the queue.
 */

test.describe.configure({ mode: 'serial' });

let f: CustomersFixture;
const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
const refs = { access: `DSR-${today}-A${tag}`, erasure: `DSR-${today}-E${tag}` };

async function db<T>(run: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL });
  await c.connect();
  try {
    return await run(c);
  } finally {
    await c.end();
  }
}

/** Two verified guest requests answered by this business (ids only, as the ledger holds). */
async function seedRequests(businessId: string): Promise<void> {
  const day = 86_400_000;
  await db(async (c) => {
    for (const [kind, reference, status, received] of [
      ['access', refs.access, 'open', 2],
      ['erasure', refs.erasure, 'in_progress', 10],
    ] as const) {
      const at = new Date(Date.now() - received * day);
      await c.query(
        `insert into data_subject_requests
           (id, reference, subject_kind, business_id, kind, channel, regime, status, received_at, due_at, created_at, updated_at)
         values (gen_random_uuid(), $1, 'guest', $2, $3, 'web_form', 'dpdp', $4, $5, $6, $5, now())`,
        [reference, businessId, kind, status, at, new Date(at.getTime() + 90 * day)],
      );
    }
  });
}

async function as(page: Page, email: string) {
  await signIn(page, email);
  await passConsent(page);
  await page.goto(`${f.host.business.base}/settings/privacy-requests`);
  await settle(page);
  await page.waitForLoadState('networkidle');
}

test.beforeAll(async () => {
  test.setTimeout(400_000);
  f = await customersFixture(`dsr-e2e-${Date.now()}`, 'QA Privacy Cafe');
});

test.afterAll(async () => {
  if (f) await db((c) => c.query('delete from data_subject_requests where business_id = $1', [f.host.business.id]));
});

test('first run: no requests yet, with how guests reach you; no toolbar over the empty state', async ({ page }) => {
  await as(page, f.manager.email);
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy requests' })).toBeVisible();
  await expect(page.getByText('No privacy requests yet')).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Search requests by reference' })).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test('manager: open count in the header, kind and reference per row, no contact details', async ({ page }) => {
  await seedRequests(f.host.business.id);
  await as(page, f.manager.email);
  await expect(page.getByText(/2 open/)).toBeVisible();
  await expect(page.getByText(refs.access)).toBeVisible();
  await expect(page.getByText(refs.erasure)).toBeVisible();
  const main = page.locator('main');
  await expect(main).not.toContainText('@');
  await expect(main).not.toContainText('+91');
  await expectNoA11yViolations(page);
});

test('the reference search narrows the list and opens the one match; a miss offers Clear', async ({ page }) => {
  await as(page, f.manager.email);
  const box = page.getByRole('searchbox', { name: 'Search requests by reference' });
  await expect(async () => {
    await box.fill(refs.erasure);
    await expect(page.getByText(refs.access)).toHaveCount(0, { timeout: 3_000 });
  }).toPass({ timeout: 20_000 });
  // One exact match opens that request's sheet straight away.
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText(refs.erasure)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('row').getByText(refs.erasure)).toBeVisible();

  await box.fill(`DSR-19990101-ZZZZ`);
  await expect(page.getByText('No requests match these filters')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: /Clear/ }).first().click();
  await expect(page.getByText(refs.access)).toBeVisible({ timeout: 15_000 });
});

test('staff: the queue is not readable', async ({ page }) => {
  await as(page, f.staff.email);
  await expect(page.getByText(refs.access)).toHaveCount(0);
  await expect(page.getByText(refs.erasure)).toHaveCount(0);
});
