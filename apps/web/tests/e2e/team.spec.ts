import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Owner } from './catalog-fixtures';
import { PASSWORD, createVerifiedUser, expectNoA11yViolations, inviteToken, passConsent, settle } from './support';
import {
  enableScheduling,
  istAt,
  istKeyFromToday,
  istMonday,
  plusDays,
  schedule,
  seedClockEntry,
  seedLeave,
  seedShift,
  team,
  teamMember,
  teamOwner,
  type TeamMemberFixture,
} from './team-fixtures';

/**
 * Team (PRD 11 §12, team-brief §13.3). Phases A and B: role gates match the
 * API, an invitation is accepted through its link, a double tap on Clock in
 * makes one shift, and a manager's correction shows on the entry. Phase C
 * (the "rota and leave" block): the business week whatever the browser's
 * zone, an overnight shift after its warning, a clash listed in the sheet,
 * Copy previous week as one request, ACCOUNTANT refused with no schedule
 * request, and leave requested by staff and approved by a manager.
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
  await expect(page.getByRole('table', { name: 'Pending invitations' }).getByText(invitee.email)).toBeVisible();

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
  await expect(page.getByText(/Edited by Ravi Menon/)).toBeVisible();
  await expect(
    page.getByRole('table', { name: /^Clock entries/ }).getByText('5 h 30', { exact: true }),
  ).toBeVisible();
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

test.describe('rota and leave', () => {
  let rota: Owner;
  let mgr: TeamMemberFixture;
  let staff: TeamMemberFixture;
  let books: TeamMemberFixture;

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    rota = await teamOwner('e2e-rota', 'Masala Junction', 'Asha Kulkarni');
    await enableScheduling(rota);
    mgr = await teamMember(rota, 'e2e-rota-ravi', 'manager', 'Ravi Menon');
    staff = await teamMember(rota, 'e2e-rota-priya', 'staff', 'Priya Sharma', mgr.call);
    books = await teamMember(rota, 'e2e-rota-neha', 'accountant', 'Neha Gupta');
  });

  const rotaUrl = (q = '') => `${rota.business.base}/team/schedule${q}`;
  const dayNum = (key: string) => Number(key.slice(8));

  /**
   * Open the rota and wait for the grid. A first load in a fresh browser
   * context is the case that once stuck on "Loading the rota…" (a query's
   * result read behind another's `||`), so no reload here: it must just load.
   */
  async function gotoRota(page: Page, url: string) {
    await page.goto(url);
    await settle(page);
    await expect(page.getByRole('grid')).toBeVisible({ timeout: 20_000 });
  }

  /** Click until the overlay shows (the first click can land before hydration). */
  async function openWith(page: Page, trigger: Locator, overlay: Locator) {
    await expect(async () => {
      await trigger.click();
      await expect(overlay).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
  }

  /** The member combobox in the shift sheet takes typing, then the option. */
  async function pickMember(page: Page, name: string) {
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('combobox').first().click();
    await page.keyboard.type(name.split(' ')[0] ?? name);
    await page.getByRole('option', { name: new RegExp(name) }).click();
  }

  test('the week and "today" are the business’s, whatever the browser’s zone', async ({ browser }) => {
    const context = await browser.newContext({ timezoneId: 'America/Los_Angeles' });
    const page = await context.newPage();
    await login(page, rota.email);
    await gotoRota(page, rotaUrl());
    const grid = page.getByRole('grid');
    const today = grid.getByRole('columnheader', { name: /, today$/ });
    await expect(today).toHaveCount(1);
    await expect(today).toHaveAccessibleName(new RegExp(`^[A-Z][a-z]{2} ${dayNum(istKeyFromToday(0))} `));
    await expectNoA11yViolations(page);
    await context.close();
  });

  test('a manager adds an overnight shift after the warning, and a clash stays in the sheet', async ({ page }) => {
    const mon = istMonday(2);
    await login(page, mgr.email);
    await gotoRota(page, rotaUrl(`?week=${mon}`));
    const sheet = page.getByRole('dialog');
    await openWith(page, page.getByRole('button', { name: `Add a shift for Priya Sharma on Tue ${dayNum(plusDays(mon, 1))}` }), sheet);
    await expect(sheet.getByRole('heading', { name: 'Add shift' })).toBeVisible();
    await sheet.getByLabel('Start').fill('22:00');
    await sheet.getByLabel('End').fill('02:00');
    await expect(sheet.getByText('Overnight shift: it ends the next day.')).toBeVisible();
    await sheet.getByRole('button', { name: 'Add shift' }).click();
    await expect(sheet).toBeHidden();
    const chip = page.getByRole('button', { name: /^Priya Sharma, 22–02.*22:00–02:00, ends the next day/ });
    await expect(chip).toBeVisible();
    await expect(chip).toContainText('+1');

    // The same evening, overlapping: the clash is listed where it was made.
    await page.getByRole('button', { name: /^Add shift/ }).first().click();
    await pickMember(page, 'Priya Sharma');
    await sheet.getByLabel('Day').fill(plusDays(mon, 1));
    await sheet.getByLabel('Start').fill('23:00');
    await sheet.getByLabel('End').fill('03:00');
    await expect(sheet.getByText(/Clashes with a shift/)).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Add shift' })).toBeDisabled();
    await expectNoA11yViolations(page);
  });

  test('Copy previous week sends one request and lists what it made', async ({ page }) => {
    const from = istMonday(4);
    for (const i of [0, 1, 2]) {
      await seedShift(rota, { businessUserId: staff.id, date: plusDays(from, i), startTime: '09:00', endTime: '17:00' });
    }
    await seedShift(rota, { businessUserId: mgr.id, date: plusDays(from, 3), startTime: '17:00', endTime: '23:00' });
    const bulk: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().includes('/schedule/shifts/bulk')) bulk.push(r.url());
    });
    await login(page, rota.email);
    await gotoRota(page, rotaUrl(`?week=${istMonday(5)}`));
    const confirm = page.getByRole('alertdialog');
    await openWith(page, page.getByRole('button', { name: /^Copy previous week/ }).first(), confirm);
    await expect(confirm.getByText(/Copies 4 shifts/)).toBeVisible();
    await confirm.getByRole('button', { name: 'Copy 4 shifts' }).click();
    const result = page.getByRole('dialog');
    await expect(result.getByText(/^4 added/)).toBeVisible();
    expect(bulk).toHaveLength(1);
    await result.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('button', { name: /^Priya Sharma, 09–17/ })).toHaveCount(3);
  });

  test('a staff member reads the rota and their own shifts, and changes nothing', async ({ page }) => {
    await seedShift(rota, {
      businessUserId: staff.id,
      date: istKeyFromToday(1),
      startTime: '10:00',
      endTime: '18:00',
      notes: 'Inventory count',
    });
    await login(page, staff.email);
    await gotoRota(page, rotaUrl());
    await expect(page.getByRole('button', { name: /^Add shift/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Copy previous week/ })).toHaveCount(0);
    await page.getByRole('radio', { name: 'My shifts' }).click();
    await expect(page.getByText('Inventory count').first()).toBeVisible();
  });

  test('an accountant gets the forbidden state, with no schedule request', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', (r) => {
      if (/\/api\/v1\/business\/[^/]+\/schedule\//.test(r.url())) requests.push(r.url());
    });
    await login(page, books.email);
    await page.goto(`${rota.business.base}/team`);
    await settle(page);
    await expect(page.getByRole('link', { name: 'Rota', exact: true })).toHaveCount(0);
    await page.goto(rotaUrl());
    await expect(page.getByText('The rota isn’t part of your role')).toBeVisible();
    await page.goto(`${rota.business.base}/team/leave`);
    await expect(page.getByText('Leave isn’t part of your role')).toBeVisible();
    expect(requests).toEqual([]);
  });

  test('staff ask for leave; a manager approves it, and never their own', async ({ page, browser }) => {
    await seedLeave(mgr, rota, { type: 'Annual', startDate: istKeyFromToday(30), endDate: istKeyFromToday(32) });
    await login(page, staff.email);
    await page.goto(`${rota.business.base}/team/leave`);
    await settle(page);
    await expect(page.getByText('No leave requested')).toBeVisible();
    const sheet = page.getByRole('dialog');
    await openWith(page, page.getByRole('button', { name: 'Request leave' }), sheet);
    await sheet.getByRole('button', { name: 'Sick' }).click();
    await sheet.getByLabel('First day').fill(istKeyFromToday(10));
    await sheet.getByLabel('Last day').fill(istKeyFromToday(9));
    await sheet.getByRole('button', { name: 'Request leave' }).click();
    await expect(sheet.getByText('The last day can’t be before the first.')).toBeVisible();
    await sheet.getByLabel('Last day').fill(istKeyFromToday(11));
    await sheet.getByRole('button', { name: 'Request leave' }).click();
    await expect(page.getByRole('table', { name: 'Leave requests' }).getByText('Pending')).toBeVisible();

    const other = await browser.newContext();
    const boss = await other.newPage();
    await login(boss, mgr.email);
    await boss.goto(`${rota.business.base}/team/leave`);
    await settle(boss);
    await expect(boss.getByRole('link', { name: /Leave/ })).toContainText('2');
    const list = boss.getByRole('table', { name: 'Leave requests' });
    const priyaRow = list.getByRole('row').filter({ hasText: 'Priya Sharma' });
    const ownRow = list.getByRole('row').filter({ hasText: 'Ravi Menon' });
    await expect(ownRow.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await expect(ownRow.getByText('Another manager or an owner decides this')).toBeVisible();
    await expectNoA11yViolations(boss);
    await priyaRow.getByRole('button', { name: 'Approve' }).click();
    await boss.getByRole('alertdialog').getByRole('button', { name: 'Approve' }).click();
    await expect(boss.getByText('Priya Sharma’s leave approved')).toBeVisible();
    await boss.getByRole('radio', { name: 'Approved' }).click();
    await expect(list.getByRole('row').filter({ hasText: 'Priya Sharma' }).getByText('Approved', { exact: true })).toBeVisible();
    await other.close();

    // The API agrees: approved, by the manager.
    const { leaveRequests } = await rota.call<{
      leaveRequests: { status: string; businessUserId: string; approvedBy: string }[];
    }>('GET', `${schedule(rota)}/leave-requests?status=approved`);
    expect(leaveRequests.find((l) => l.businessUserId === staff.id)?.approvedBy).toBe(mgr.userId);
  });
});
