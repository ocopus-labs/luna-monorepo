import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import {
  istAt,
  pendingInvite,
  seedClockEntry,
  setUserEmail,
  team,
  teamMember,
  teamOwner,
  type TeamMemberFixture,
} from '../e2e/team-fixtures';
import { createVerifiedUser, passConsent, settle, signIn } from '../e2e/support';
import pg from 'pg';

/**
 * Design-review screenshots of Team, phases A and B (team-brief §13.4;
 * docs/frontend/design/screens/team): members, invites, the member sheet,
 * access, PIN, status dialogs, the clock, attendance, states and the invite
 * link, at 375 / 768 / 1024 / 1280, light and dark.
 *
 *   SHOTS=tm01,tm09 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts team
 */

const ROOT = fileURLToPath(new URL('../../../../docs/frontend/design/screens/team/', import.meta.url));
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };
const ALL = [375, 768, 1024, 1280];
const W = [375, 1280];

type Who = 'owner' | 'manager' | 'staff' | 'stranger' | 'anon';

interface Shot {
  name: string;
  path: (ctx: Ctx) => string;
  widths: readonly number[];
  as: Who;
  act?: (page: Page, ctx: Ctx) => Promise<void>;
  full?: boolean;
}

interface Ctx {
  host: Owner;
  priya: TeamMemberFixture;
  ravi: TeamMemberFixture;
  kabir: TeamMemberFixture;
  pending: { token: string };
  expired: { token: string };
}

const openSheetFor = (name: string) => async (p: Page) => {
  await p.getByRole('link', { name: new RegExp(name) }).first().click();
  await p.getByRole('dialog').waitFor();
  await p.waitForTimeout(400);
};

const shots: Shot[] = [
  { name: 'tm01-members-owner', path: ({ host }) => `${host.business.base}/team`, widths: ALL, as: 'owner', full: true },
  { name: 'tm02-members-staff', path: ({ host }) => `${host.business.base}/team`, widths: W, as: 'staff', full: true },
  { name: 'tm03-pending-invites', path: ({ host }) => `${host.business.base}/team?view=invites`, widths: W, as: 'owner' },
  { name: 'tm04-member-sheet-manager', path: ({ host }) => `${host.business.base}/team`, widths: ALL, as: 'manager', act: openSheetFor('Priya') },
  { name: 'tm04b-member-sheet-own', path: ({ host }) => `${host.business.base}/team`, widths: W, as: 'manager', act: openSheetFor('Ravi') },
  {
    name: 'tm05-permission-editor',
    path: ({ host }) => `${host.business.base}/team`,
    widths: [375, 1024, 1280],
    as: 'owner',
    act: async (p) => {
      await openSheetFor('Priya')(p);
      await p.getByRole('button', { name: 'Edit access' }).click();
      await p.getByRole('switch').nth(1).click();
      await p.waitForTimeout(300);
    },
  },
  {
    name: 'tm06-invite-owner',
    path: ({ host }) => `${host.business.base}/team`,
    widths: [375, 768, 1280],
    as: 'owner',
    act: async (p) => {
      await p.getByRole('button', { name: /^Invite/ }).first().click();
      await p.getByRole('dialog').waitFor();
      await p.getByLabel('Email').fill('Rahul.Verma@example.com');
    },
  },
  {
    name: 'tm06b-invite-manager',
    path: ({ host }) => `${host.business.base}/team`,
    widths: W,
    as: 'manager',
    act: async (p) => {
      await p.getByRole('button', { name: /^Invite/ }).first().click();
      await p.getByRole('dialog').waitFor();
    },
  },
  {
    name: 'tm07-suspend-confirm',
    path: ({ host }) => `${host.business.base}/team`,
    widths: W,
    as: 'owner',
    act: async (p) => {
      await openSheetFor('Priya')(p);
      await p.getByRole('button', { name: 'Suspend' }).click();
      await p.getByRole('alertdialog').waitFor();
    },
  },
  {
    name: 'tm07b-last-owner',
    path: ({ host }) => `${host.business.base}/team`,
    widths: W,
    as: 'owner',
    act: openSheetFor('Asha'),
  },
  {
    name: 'tm08-pin-weak',
    path: ({ host }) => `${host.business.base}/team`,
    widths: W,
    as: 'manager',
    act: async (p) => {
      await openSheetFor('Ravi')(p);
      await p.getByRole('button', { name: /Set PIN|Change PIN/ }).click();
      const dialog = p.getByRole('dialog').last();
      await dialog.getByLabel('New PIN', { exact: true }).fill('1234');
      await dialog.getByLabel('New PIN again').fill('1234');
      await dialog.getByRole('button', { name: /Set PIN|Change PIN/ }).click();
    },
  },
  { name: 'tm09-clock-off', path: ({ host }) => `${host.business.base}/dashboard`, widths: ALL, as: 'owner' },
  {
    name: 'tm09b-clock-popover',
    path: ({ host }) => `${host.business.base}/team`,
    widths: ALL,
    as: 'staff',
    act: async (p) => {
      await p.locator('[data-clock]:visible').getByRole('button', { name: /On shift/ }).first().click();
      await p.waitForTimeout(400);
    },
  },
  { name: 'tm09c-clock-till', path: ({ host }) => `${host.business.base}/pos`, widths: [768, 1280], as: 'staff' },
  { name: 'tm10-attendance-day', path: ({ host }) => `${host.business.base}/team/attendance?date=${istKey(1)}`, widths: ALL, as: 'manager' },
  { name: 'tm10b-attendance-today', path: ({ host }) => `${host.business.base}/team/attendance`, widths: W, as: 'owner' },
  { name: 'tm10c-attendance-week', path: ({ host }) => `${host.business.base}/team/attendance?view=week`, widths: [768, 1024, 1280], as: 'manager' },
  {
    name: 'tm10d-correction',
    path: ({ host }) => `${host.business.base}/team/attendance?date=${istKey(2)}`,
    widths: W,
    as: 'manager',
    act: async (p) => {
      await p.getByRole('button', { name: /Actions for Priya/ }).first().click();
      await p.getByRole('menuitem', { name: 'Correct times' }).click();
      await p.getByRole('dialog').waitFor();
    },
  },
  { name: 'tm15-attendance-forbidden', path: ({ host }) => `${host.business.base}/team/attendance`, widths: W, as: 'staff' },
  { name: 'tm16-invite-signed-out', path: ({ pending }) => `/invite/${pending.token}`, widths: [375, 768, 1280], as: 'anon' },
  { name: 'tm16b-invite-expired', path: ({ expired }) => `/invite/${expired.token}`, widths: W, as: 'anon' },
  { name: 'tm16c-invite-wrong-account', path: ({ pending }) => `/invite/${pending.token}`, widths: W, as: 'stranger' },
  { name: 'tm16d-invite-bad-link', path: () => `/invite/not-a-real-token`, widths: W, as: 'anon' },
];

function istKey(daysAgo: number): string {
  return istAt(daysAgo, '12:00').toISOString().slice(0, 10);
}

async function login(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, email);
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);
}

async function seed(): Promise<{ ctx: Ctx; emails: Record<Who, string | null> }> {
  const real = { realEmail: true };
  const host = await teamOwner('shots-team', 'Masala Junction', 'Asha Kulkarni', real);
  const ravi = await teamMember(host, 'shots-team-ravi', 'manager', 'Ravi Menon', host.call, real);
  const priya = await teamMember(host, 'shots-team-priya', 'staff', 'Priya Sharma', ravi.call, real);
  const arjun = await teamMember(host, 'shots-team-arjun', 'staff', 'Arjun Nair', ravi.call, real);
  const meera = await teamMember(host, 'shots-team-meera', 'staff', 'Meera Iyer', host.call, real);
  const kabir = await teamMember(host, 'shots-team-kabir', 'staff', 'Kabir Singh', host.call, real);
  await teamMember(host, 'shots-team-neha', 'accountant', 'Neha Gupta', host.call, real);
  await host.call('POST', `${team(host)}/${kabir.id}/suspend`, { reason: 'On leave until November' });
  // Priya's access is narrowed by one permission (a revoked default).
  const tree = await host.call<{ roleDefaults: Record<string, string[]> }>('GET', `${team(host)}/permissions`);
  const staffDefaults = tree.roleDefaults.staff ?? [];
  await host.call('PATCH', `${team(host)}/${priya.id}/permissions`, { permissions: staffDefaults.slice(1) });

  // A week of clock entries, one auto-closed, one corrected, and three on duty now.
  for (const [who, days] of [
    [priya, [1, 2, 3, 5, 6]],
    [arjun, [1, 2, 4, 5]],
    [meera, [1, 3, 4, 6]],
    [ravi, [1, 2, 3, 4, 5]],
  ] as const) {
    for (const d of days) {
      const start = istAt(d, who === ravi ? '09:02' : d % 2 ? '10:58' : '17:05');
      const end = new Date(start.getTime() + (who === ravi ? 8.5 : d % 2 ? 6.2 : 7.4) * 3_600_000);
      await seedClockEntry(host, who.userId, { start, end });
    }
  }
  await seedClockEntry(host, priya.userId, { start: istAt(4, '22:10'), autoClosed: true });
  const toFix = await seedClockEntry(host, arjun.userId, { start: istAt(3, '22:10'), autoClosed: true });
  await host.call('PATCH', `${team(host)}/shifts/${toFix}`, {
    clockOutAt: istAt(2, '02:05').toISOString(),
    reason: 'Closed the bar, forgot to clock out.',
  });
  await seedClockEntry(host, ravi.userId, { start: new Date(Date.now() - (2 * 60 + 14) * 60_000) });
  await seedClockEntry(host, priya.userId, { start: new Date(Date.now() - (3 * 60 + 41) * 60_000) });
  await seedClockEntry(host, arjun.userId, { start: new Date(Date.now() - 47 * 60_000) });

  // Ravi holds an approval PIN.
  await ravi.call('PUT', `/api/v1/business/${host.business.id}/manager-pin`, { pin: '2580' });

  const pending = await pendingInvite(host, 'rohan.das@example.com', 'staff');
  await pendingInvite(host, 'farah.khan@example.com', 'manager');
  const expired = await pendingInvite(host, 'old.invite@example.com', 'staff');
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL });
  await client.connect();
  await client.query(`update team_invitations set expires_at = now() - interval '1 day', sent_at = now() - interval '8 days' where id = $1`, [expired.id]);
  await client.end();

  const strangerUser = await createVerifiedUser('shots-team-stranger');
  const stranger = { email: await setUserEmail(strangerUser.email, 'Vikram Rao') };
  return {
    ctx: { host, priya, ravi, kabir, pending, expired },
    emails: { owner: host.email, manager: ravi.email, staff: priya.email, stranger: stranger.email, anon: null },
  };
}

async function shoot(browser: Browser, who: Who, list: Shot[], ctx: Ctx, email: string | null) {
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'Asia/Kolkata' });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  if (email) await login(page, email);
  for (const shot of list) {
    for (const width of shot.widths) {
      if (!WIDTHS.includes(width)) continue;
      for (const theme of THEMES) {
        await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(shot.path(ctx));
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await settle(page);
        try {
          await shot.act?.(page, ctx);
        } catch (error) {
          console.warn(`${shot.name} @${width}: ${String(error).split('\n')[0]}`);
        }
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${ROOT}${shot.name}-${width}-${theme}.png`, fullPage: shot.full === true });
        await page.keyboard.press('Escape').catch(() => {});
      }
    }
  }
  await context.close();
}

test('team screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only) for (const f of readdirSync(ROOT)) if (f.endsWith('.png')) rmSync(`${ROOT}${f}`);
  const { ctx, emails } = await seed();
  for (const who of ['owner', 'manager', 'staff', 'stranger', 'anon'] as const) {
    const list = shots.filter((s) => s.as === who && (!only || only.some((o) => s.name.startsWith(o))));
    if (list.length === 0) continue;
    await shoot(browser, who, list, ctx, emails[who]);
  }
});
