import { expect, test, type Page } from '@playwright/test';
import type { Owner } from './catalog-fixtures';
import { PASSWORD, createVerifiedUser, expectNoA11yViolations, inviteToken, passConsent, settle } from './support';
import { istAt, seedClockEntry, team, teamMember, teamOwner, type TeamMemberFixture } from './team-fixtures';

/**
 * Team, phases A and B (PRD 11 §12, team-brief §13.3): role gates match the
 * API, an invitation is accepted through its link, a double tap on Clock in
 * makes one shift, and a manager's correction shows on the entry.
 */
test.describe.configure({ mode: 'serial' });

let host: Owner;
let ravi: TeamMemberFixture;
let priya: TeamMemberFixture;
let neha: TeamMemberFixture;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  host = await teamOwner('e2e-team', 'Masala Junction', 'Asha Kulkarni');
  ravi = await teamMember(host, 'e2e-team-ravi', 'manager', 'Ravi Menon');
  priya = await teamMember(host, 'e2e-team-priya', 'staff', 'Priya Sharma', ravi.call);
  neha = await teamMember(host, 'e2e-team-neha', 'accountant', 'Neha Gupta');
});

/**
 * Submit the sign-in form on the current /login URL, waiting out Better
 * Auth's per-IP sign-in limit after the seeding.
 */
async function submitLogin(page: Page, email: string) {
  const at = page.url();
  for (let attempt = 0; ; attempt++) {
    await page.waitForLoadState('networkidle');
    const field = page.getByLabel('Email');
    if ((await field.inputValue()) !== email) await field.fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    const ok = await page
      .waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    if (ok) return;
    if (attempt >= 5) throw new Error(`Could not sign in as ${email}`);
    await page.waitForTimeout(20_000);
    await page.goto(at);
  }
}

async function login(page: Page, email: string) {
  test.setTimeout(300_000);
  await page.goto('/login');
  await submitLogin(page, email);
  await passConsent(page);
}

/** Click Invite until the dialog shows (the first click can land before hydration). */
async function openInvite(page: Page) {
  await expect(async () => {
    await page.getByRole('button', { name: /^Invite/ }).click();
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

test('staff see colleagues’ names, roles and status, not emails or manager tools', async ({ page }) => {
  await login(page, priya.email);
  await page.goto(`${host.business.base}/team`);
  await settle(page);
  await expect(page.getByRole('heading', { name: 'Team', level: 1 })).toBeVisible();
  await expect(page.getByText('Ravi Menon')).toBeVisible();
  await expect(page.getByText(ravi.email)).toHaveCount(0);
  await expect(page.getByRole('table', { name: 'Team members' }).getByText(priya.email)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Invite/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Export/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Attendance/ })).toHaveCount(0);
  await expect(page.getByLabel('Team figures')).toHaveCount(0);

  // By URL too: forbidden, and no history request is made.
  const history: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/team/shifts/history')) history.push(r.url());
  });
  await page.goto(`${host.business.base}/team/attendance`);
  await expect(page.getByText('Attendance is for managers')).toBeVisible();
  expect(history).toEqual([]);
});

test('a manager invites staff only, and sees no actions on owners', async ({ page }) => {
  await login(page, ravi.email);
  await page.goto(`${host.business.base}/team`);
  await settle(page);
  await openInvite(page);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('radio', { name: /Staff/ })).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /Manager/ })).toHaveCount(0);
  await expect(dialog.getByRole('radio', { name: /Accountant/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Actions for Asha Kulkarni' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Actions for Priya Sharma' })).toBeVisible();
});

test('an accountant reads the team and changes nobody', async ({ page }) => {
  await login(page, neha.email);
  await page.goto(`${host.business.base}/team`);
  await settle(page);
  await expect(page.getByText('Priya Sharma')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Invite/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Actions for Priya Sharma' })).toHaveCount(0);
});

test('invite → accept: the invited person joins through the link', async ({ page, browser }) => {
  const invitee = await createVerifiedUser('e2e-team-invitee');
  await login(page, host.email);
  await page.goto(`${host.business.base}/team`);
  await settle(page);
  await expectNoA11yViolations(page);
  await openInvite(page);
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Email').fill(invitee.email.toUpperCase());
  await dialog.getByRole('radio', { name: /Staff/ }).check();
  await dialog.getByRole('button', { name: 'Send invite' }).click();
  await expect(page.getByText(`Invitation sent to ${invitee.email}`)).toBeVisible();
  await expect(page.getByRole('list', { name: 'Pending invitations' }).getByText(invitee.email)).toBeVisible();

  const { invitations } = await host.call<{ invitations: { id: string; email: string }[] }>(
    'GET',
    `${team(host)}/invitations`,
  );
  const id = invitations.find((i) => i.email === invitee.email)?.id;
  expect(id).toBeTruthy();
  const token = await inviteToken(id!);

  const other = await browser.newContext();
  const guest = await other.newPage();
  await guest.goto(`/invite/${token}`);
  await expect(guest.getByRole('heading', { name: 'Join Masala Junction' })).toBeVisible();
  await expect(guest.getByText(invitee.email).first()).toBeVisible();
  await guest.getByRole('link', { name: 'I already have an account' }).click();
  await guest.waitForURL(/\/login/);
  await expect(guest.getByLabel('Email')).toHaveValue(invitee.email);
  await submitLogin(guest, invitee.email);
  await passConsent(guest);
  if (!guest.url().includes('/invite/')) await guest.goto(`/invite/${token}`);
  await guest.getByRole('button', { name: 'Join Masala Junction' }).click();
  // A new account is held at consent first (PRD 01), then lands in the business.
  await guest.waitForURL(/\/consent|\/dashboard/);
  await passConsent(guest);
  await guest.waitForURL(new RegExp(`${host.business.base}/dashboard`));
  await other.close();

  await page.goto(`${host.business.base}/team`);
  await settle(page);
  await expect(page.getByRole('table', { name: 'Team members' }).getByText(invitee.email)).toBeVisible();
});

test('clock in: a double tap makes one shift, then clock out', async ({ page }) => {
  await login(page, priya.email);
  await page.goto(`${host.business.base}/team`);
  await settle(page);
  const clock = page.locator('[data-clock]:visible').first();
  await clock.getByRole('button', { name: 'Clock in' }).dblclick();
  await expect(clock.getByRole('button', { name: /On shift/ })).toBeVisible();

  const active = await ravi.call<{ shifts: { userId: string }[] }>('GET', `${team(host)}/shifts/active`);
  expect(active.shifts.filter((s) => s.userId === priya.userId)).toHaveLength(1);

  await clock.getByRole('button', { name: /On shift/ }).click();
  await page.getByRole('dialog', { name: 'Your shift' }).getByRole('button', { name: 'Clock out' }).click();
  await expect(page.getByText(/Clocked out · \d+ m worked|Clocked out · \d+ h \d+ worked/)).toBeVisible();
  await expect(clock.getByRole('button', { name: 'Clock in' })).toBeVisible();
});

test('a manager corrects a forgotten clock-out, and the entry says so', async ({ page }) => {
  const start = istAt(1, '18:00');
  await seedClockEntry(host, priya.userId, { start, autoClosed: true });
  const key = new Date(start.getTime() + 330 * 60_000).toISOString().slice(0, 10);

  await login(page, ravi.email);
  await page.goto(`${host.business.base}/team/attendance?date=${key}`);
  await settle(page);
  await expect(page.getByText('Auto-closed · check')).toBeVisible();
  await page.getByRole('button', { name: /Actions for Priya Sharma/ }).first().click();
  await page.getByRole('menuitem', { name: 'Correct times' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Clock-out date').fill(key);
  await dialog.getByLabel('Clock-out time').fill('23:30');
  await dialog.getByRole('button', { name: 'Save correction' }).click();
  await expect(dialog.getByText('Say why you’re correcting it.')).toBeVisible();
  await dialog.getByLabel('Reason').fill('Forgot to clock out after closing.');
  await dialog.getByRole('button', { name: 'Save correction' }).click();
  await expect(page.getByRole('button', { name: 'Edited by Ravi Menon' })).toBeVisible();
  await expect(page.getByText('5 h 30', { exact: true })).toBeVisible();
});

test('commissions stay deferred: no request, and the route is not found', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (r) => {
    if (/\/api\/v1\/.*commissions/.test(r.url())) calls.push(r.url());
  });
  await login(page, host.email);
  await page.goto(`${host.business.base}/team`);
  await settle(page);
  const res = await page.goto(`${host.business.base}/team/commissions`);
  expect(res?.status()).toBe(404);
  expect(calls).toEqual([]);
});
