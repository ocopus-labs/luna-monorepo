import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { member } from './catalog-fixtures';
import {
  campaignsFixture,
  createCampaign,
  insideCampaignWindow,
  recipientCounts,
  unsubscribeToken,
  type CampaignsFixture,
} from './campaigns-fixtures';
import { API_URL, expectNoA11yViolations, passConsent, settle, signIn } from './support';

/**
 * Customers phase C in the browser (customers-brief §12.3, PRD 10 §12): the
 * audience breakdown, a send to 5 customers of whom 2 consented → 2 emails,
 * a double send → still 2 recipient rows, the anonymous unsubscribe page
 * (and the next audience excludes that customer), a 22:00 schedule refused,
 * the masked segment preview, and the role gate. The API runs with
 * MAIL_DELIVERY=off: nothing is delivered.
 */

let f: CampaignsFixture;
let staff: { email: string; name: string };

test.describe.configure({ timeout: 240_000 });

test.beforeAll(async () => {
  test.setTimeout(400_000);
  f = await campaignsFixture(`cmp-e2e-${Date.now()}`);
  staff = await member(f.host, `cmp-e2e-staff-${Date.now()}`, 'staff');
});

const biz = () => f.host.business.base;
const api = () => `/api/v1/business/${f.host.business.id}`;

const sessions = new Map<string, Awaited<ReturnType<BrowserContext['cookies']>>>();
async function as(page: Page, email: string, path: string) {
  const saved = sessions.get(email);
  if (saved) {
    await page.context().addCookies(saved);
  } else {
    // Sign-in is rate limited; earlier suites in the same run may have used it up.
    for (let attempt = 0; ; attempt++) {
      try {
        // A refused sign-in stays on /login; fail fast and retry instead of
        // waiting out the whole test.
        page.setDefaultNavigationTimeout(15_000);
        await signIn(page, email);
        page.setDefaultNavigationTimeout(0);
        break;
      } catch (error) {
        if (attempt >= 5) throw error;
        await page.waitForTimeout(20_000);
      }
    }
    await passConsent(page);
    sessions.set(email, await page.context().cookies());
  }
  await page.goto(path);
  await settle(page);
  await page.waitForLoadState('networkidle').catch(() => {});
}

test('the audience says who gets it and who doesn’t, and why', async ({ page }) => {
  await as(page, f.manager.email, `${biz()}/campaigns/new`);
  // Asha and Meera consented; Ravi never did and Nisha withdrew; Kabir has no email.
  await expect(page.getByTestId('will-receive')).toHaveText('2');
  const excluded = page.getByRole('list', { name: /Excluded from this campaign/ });
  await expect(excluded.getByText('No email consent')).toBeVisible();
  await expect(excluded.getByText('No email address')).toBeVisible();
  await expectNoA11yViolations(page);
});

// Before the send tests: they use up Asha's frequency cap and Meera unsubscribes.
test('a schedule at 22:00 is refused', async ({ page }) => {
  const id = await createCampaign(f.host, { name: 'Late one', subject: 'Late', body: 'Late' });
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
    new Date(Date.now() + 86_400_000),
  );
  const refused = await f.host
    .call('POST', `${api()}/campaigns/${id}/send`, {
      idempotencyKey: `late-${Date.now()}`,
      sendAt: `${day}T22:00`,
    })
    .then(
      () => null,
      (e: unknown) => String(e),
    );
  expect(refused).toContain('CAMPAIGN_OUTSIDE_SEND_WINDOW');

  await as(page, f.manager.email, `${biz()}/campaigns/new`);
  await expect(page.getByTestId('will-receive')).not.toHaveText('');
  await page.getByRole('button', { name: /^Next/ }).click();
  await page.getByRole('textbox', { name: /Campaign name/ }).fill('Late');
  await page.getByRole('textbox', { name: /^Subject/ }).fill('Late');
  await page.getByRole('textbox', { name: /^Message/ }).fill('Late');
  await page.getByRole('button', { name: /^Next/ }).click();
  await page.getByRole('radio', { name: /Schedule/ }).click();
  await page.getByLabel(/Time/).fill('22:30');
  await expect(
    page.getByText('Emails go out between 08:00 and 22:00.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /^Schedule$/ })).toBeDisabled();
});

test('compose, review and send: 5 customers, 2 consented → 2 emails; status and figures follow', async ({
  page,
}) => {
  test.skip(!insideCampaignWindow(), 'Send now only works inside the 08:00–22:00 test window');
  await as(page, f.manager.email, `${biz()}/campaigns/new`);
  await expect(page.getByTestId('will-receive')).toHaveText('2');
  await page.getByRole('button', { name: /^Next/ }).click();
  await page.getByRole('textbox', { name: /Campaign name/ }).fill('E2E thali week');
  await page.getByRole('textbox', { name: /^Subject/ }).fill('The thali is back');
  await page.getByRole('textbox', { name: /^Message/ }).fill('Hello,\n\nOur **thali** is back.');
  // The preview carries the fixed footer the server appends.
  await expect(
    page.frameLocator('iframe[title="Email preview"]').getByText('Unsubscribe'),
  ).toBeVisible();
  await page.getByRole('button', { name: /^Next/ }).click();
  await expect(page.getByTestId('cost-line')).toContainText('Sends 2 emails');
  await page.getByRole('button', { name: /^Send$/ }).click();
  const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog')).last();
  await confirm.getByRole('button', { name: /Send 2 emails/ }).click();
  await page.waitForURL(/\/campaigns\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Sent', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  const id = page.url().split('/').pop()!;
  await expect.poll(() => recipientCounts(id), { timeout: 30_000 }).toEqual({ sent: 2 });
});

test('a double send makes one transition and one row per customer', async () => {
  test.skip(!insideCampaignWindow(), 'Send now only works inside the 08:00–22:00 test window');
  const id = await createCampaign(f.host, { name: 'Double tap', subject: 'Hi', body: 'Hello' });
  const send = (key: string) =>
    f.host.call('POST', `${api()}/campaigns/${id}/send`, { idempotencyKey: key }).then(
      () => 'ok',
      (e: unknown) => String(e),
    );
  const [a, b] = await Promise.all([send(`e2e-${Date.now()}-a`), send(`e2e-${Date.now()}-b`)]);
  expect([a, b].filter((r) => r === 'ok')).toHaveLength(1);
  expect([a, b].find((r) => r !== 'ok')).toContain('CAMPAIGN_ALREADY_SENDING');
  await expect
    .poll(async () => {
      const c = await recipientCounts(id);
      return (c.sent ?? 0) + (c.excluded ?? 0) + (c.pending ?? 0) + (c.sending ?? 0);
    })
    .toBe(2);
});

test('the unsubscribe page works anonymously and the next audience excludes that customer', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const token = unsubscribeToken(f.host.business.id, f.meera.id, null);
  await page.goto(`/unsubscribe/${token}`);
  // The button needs the page hydrated (it posts from the browser).
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: /Unsubscribe from/ })).toBeVisible();
  await expect(page.getByText(/m•••@example\.in/)).toBeVisible();
  await expect(page.getByText(/meera\./)).toHaveCount(0);
  await page.getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(page.getByRole('heading', { name: 'You’re unsubscribed' })).toBeVisible();
  await expectNoA11yViolations(page);

  await page.reload();
  await expect(page.getByRole('heading', { name: 'You’re already unsubscribed' })).toBeVisible();

  await page.goto(`/unsubscribe/${token.slice(0, -4)}AAAA`);
  await expect(page.getByRole('heading', { name: 'This link isn’t valid' })).toBeVisible();
  await context.close();

  // RFC 8058 one-click: a bare POST is honoured too (idempotent).
  const r = await fetch(`${API_URL}/api/v1/public/unsubscribe/${token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'List-Unsubscribe=One-Click',
  });
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ alreadyUnsubscribed: true });

  const audience = await f.host.call<{ excluded: { unsubscribed: number } }>(
    'POST',
    `${api()}/campaigns/audience`,
    {},
  );
  expect(audience.excluded.unsubscribed).toBeGreaterThanOrEqual(1);
});

test('the segment builder shows a live count and masked rows only', async ({ page }) => {
  await as(page, f.manager.email, `${biz()}/campaigns/segments`);
  await expect(page.getByRole('cell', { name: 'Regulars', exact: true })).toBeVisible();
  await page
    .getByRole('button', { name: /New segment/ })
    .filter({ visible: true })
    .first()
    .click();
  const sheet = page.getByRole('dialog', { name: 'New segment' });
  await sheet.getByRole('textbox', { name: /^Name/ }).fill('Tagged regulars');
  await sheet.getByRole('button', { name: /Add rule/ }).click();
  await page.getByRole('menuitem', { name: 'Tags' }).click();
  await sheet.getByRole('textbox', { name: /tags/ }).fill('Regular');
  await expect(sheet.getByTestId('segment-count')).toContainText('3 customers');
  await expect(sheet.getByText(/a•••@example\.in/)).toBeVisible();
  // Never the address itself.
  await expect(sheet.getByText(/asha\./)).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Save segment' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('cell', { name: 'Tagged regulars', exact: true })).toBeVisible();
});

test('staff can’t open campaigns', async ({ page }) => {
  await as(page, staff.email, `${biz()}/campaigns`);
  await expect(page.getByRole('heading', { name: 'Campaigns are run by managers' })).toBeVisible();
  const r = await page.request.get(`${API_URL}${api()}/campaigns`);
  expect(r.status()).toBe(403);
});
