import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import {
  enableScheduling,
  istAt,
  istKeyFromToday,
  istMonday,
  plusDays,
  seedClockEntry,
  seedLeave,
  seedShift,
  seedTemplate,
  teamMember,
  teamOwner,
  type TeamMemberFixture,
} from '../e2e/team-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of Team phase C (team-brief §7, §8, §13.4;
 * docs/frontend/design/screens/team, tm17 onwards): the week rota with leave
 * bands, overnight chips and today's attendance, the shift sheet with an
 * overnight warning and a clash, templates, apply-template, copy previous
 * week, my shifts, leave for staff and managers, and the rota's states, at
 * 375 / 768 / 1024 / 1280, light and dark. Phases A and B are `team.shots.ts`.
 *
 *   SHOTS=tm17 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts team-rota
 */

const ROOT = fileURLToPath(new URL('../../../../docs/frontend/design/screens/team/', import.meta.url));
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };
const ALL = [375, 768, 1024, 1280];
const W = [375, 1280];
const PHASE_C = /^tm(1[7-9]|2\d)/;

type Who = 'owner' | 'manager' | 'staff' | 'accountant' | 'owner2';

interface Ctx {
  host: Owner;
  host2: Owner;
}

interface Shot {
  name: string;
  path: (ctx: Ctx) => string;
  widths: readonly number[];
  as: Who;
  act?: (page: Page) => Promise<void>;
  /** Before navigation (route stubs for loading / error); routes are cleared after. */
  before?: (page: Page) => Promise<void>;
  full?: boolean;
}

const rota = (q = '') => ({ host }: Ctx) => `${host.business.base}/team/schedule${q}`;
const leave = (q = '') => ({ host }: Ctx) => `${host.business.base}/team/leave${q}`;

const shots: Shot[] = [
  { name: 'tm17-rota-week', path: rota(), widths: ALL, as: 'owner', full: true },
  { name: 'tm17b-rota-staff', path: rota(), widths: [375, 768, 1280], as: 'staff', full: true },
  { name: 'tm17c-rota-empty-week', path: rota(`?week=${istMonday(3)}`), widths: W, as: 'manager' },
  {
    name: 'tm18-shift-add-conflict',
    path: rota(),
    widths: [768, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByRole('button', { name: /^Add shift/ }).first().click();
      const sheet = p.getByRole('dialog');
      await sheet.getByRole('combobox').first().click();
      await p.keyboard.type('Priya');
      await p.getByRole('option', { name: /Priya Sharma/ }).click();
      await sheet.getByLabel('Day').fill(istMonday(0));
      await sheet.getByLabel('Start').fill('22:00');
      await sheet.getByLabel('End').fill('02:00');
      await sheet.getByText(/Clashes with/).waitFor({ timeout: 8000 });
    },
  },
  {
    name: 'tm18b-shift-edit',
    path: rota(),
    widths: [375, 1280],
    as: 'owner',
    act: async (p) => {
      await p.getByRole('button', { name: /^Ravi Menon, 09–17/ }).first().click();
      await p.getByRole('dialog').waitFor();
    },
  },
  {
    name: 'tm18c-shift-staff-readonly',
    path: rota(`?week=${istMonday(-1)}`),
    widths: [1280],
    as: 'staff',
    act: async (p) => {
      await p.getByRole('button', { name: /^Priya Sharma, 22–02/ }).first().click();
      await p.getByRole('dialog').waitFor();
    },
  },
  {
    name: 'tm19-templates',
    path: rota(),
    widths: W,
    as: 'owner',
    act: async (p) => {
      await p.getByRole('button', { name: 'Templates' }).click();
      await p.getByRole('menuitem', { name: 'Edit templates' }).click();
      await p.getByRole('dialog').waitFor();
      await p.getByRole('button', { name: 'Edit Close' }).click();
    },
  },
  {
    name: 'tm19b-apply-template',
    path: rota(`?week=${istMonday(2)}`),
    widths: W,
    as: 'owner',
    act: async (p) => {
      await p.getByRole('button', { name: 'Templates' }).click();
      await p.getByRole('menuitem', { name: /Apply a template/ }).click();
      const d = p.getByRole('dialog');
      await d.waitFor();
      await d.getByText('Priya Sharma').click();
      await d.getByText('Arjun Nair').click();
    },
  },
  {
    name: 'tm19c-copy-week-confirm',
    path: rota(`?week=${istMonday(1)}`),
    widths: W,
    as: 'owner',
    act: async (p) => {
      await p.getByRole('button', { name: /Copy previous week/ }).first().click();
      await p.getByRole('alertdialog').getByText(/Copies \d+ shifts/).waitFor();
    },
  },
  {
    name: 'tm19d-copy-week-result',
    path: rota(`?week=${istMonday(1)}`),
    widths: W,
    as: 'owner',
    act: async (p) => {
      await p.getByRole('button', { name: /Copy previous week/ }).first().click();
      await p.getByRole('alertdialog').getByRole('button', { name: /^Copy \d+/ }).click();
      await p.getByRole('dialog').getByRole('heading', { name: 'Added', exact: true }).waitFor();
    },
  },
  { name: 'tm20-my-shifts', path: rota('?view=mine'), widths: [375, 768, 1280], as: 'staff' },
  { name: 'tm21-leave-manager', path: leave(), widths: [375, 768, 1280], as: 'manager' },
  { name: 'tm21b-leave-all', path: leave('?status=all'), widths: W, as: 'owner' },
  { name: 'tm21c-leave-staff', path: leave(), widths: [375, 768, 1280], as: 'staff' },
  {
    name: 'tm21d-leave-request',
    path: leave(),
    widths: W,
    as: 'staff',
    act: async (p) => {
      await p.getByRole('button', { name: 'Request leave' }).click();
      await p.getByRole('dialog').getByRole('button', { name: 'Sick' }).click();
    },
  },
  {
    name: 'tm21e-leave-approve',
    path: leave(),
    widths: W,
    as: 'owner',
    act: async (p) => {
      await p.getByRole('button', { name: 'Approve' }).first().click();
      await p.getByRole('alertdialog').waitFor();
    },
  },
  { name: 'tm22-rota-accountant', path: rota(), widths: W, as: 'accountant' },
  { name: 'tm22b-rota-scheduling-off', path: ({ host2 }) => `${host2.business.base}/team/schedule`, widths: W, as: 'owner2' },
  { name: 'tm22c-leave-scheduling-off', path: ({ host2 }) => `${host2.business.base}/team/leave`, widths: W, as: 'owner2' },
  {
    name: 'tm23-member-upcoming',
    path: ({ host }) => `${host.business.base}/team`,
    widths: W,
    as: 'manager',
    act: async (p) => {
      await p.getByRole('link', { name: /Priya/ }).first().click();
      await p.getByRole('dialog').waitFor();
      await p.waitForTimeout(600);
      await p.getByRole('heading', { name: 'Upcoming shifts' }).scrollIntoViewIfNeeded();
    },
  },
  {
    name: 'tm24-rota-loading',
    path: rota(),
    widths: W,
    as: 'owner',
    before: async (p) => {
      await p.route('**/schedule/roster**', () => new Promise(() => {}));
    },
  },
  {
    name: 'tm24b-rota-error',
    path: rota(),
    widths: W,
    as: 'owner',
    act: async (p) => {
      await p.getByText('Couldn’t load the rota').waitFor({ timeout: 30_000 });
    },
    before: async (p) => {
      await p.route('**/schedule/roster**', (r) =>
        r.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ statusCode: 500, message: ['Internal server error'] }),
        }),
      );
    },
  },
];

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

async function seed(): Promise<{ ctx: Ctx; emails: Record<Who, string> }> {
  const real = { realEmail: true };
  const host = await teamOwner('shots-rota', 'Masala Junction', 'Asha Kulkarni', real);
  await enableScheduling(host);
  const ravi = await teamMember(host, 'shots-rota-ravi', 'manager', 'Ravi Menon', host.call, real);
  const priya = await teamMember(host, 'shots-rota-priya', 'staff', 'Priya Sharma', ravi.call, real);
  const arjun = await teamMember(host, 'shots-rota-arjun', 'staff', 'Arjun Nair', ravi.call, real);
  const meera = await teamMember(host, 'shots-rota-meera', 'staff', 'Meera Iyer', host.call, real);
  const neha = await teamMember(host, 'shots-rota-neha', 'accountant', 'Neha Gupta', host.call, real);
  const kabir = await teamMember(host, 'shots-rota-kabir', 'staff', 'Kabir Singh', host.call, real);
  const members = await host.call<{ members: { id: string; role: string }[] }>(
    'GET',
    `/api/v1/business/${host.business.id}/team?limit=100&offset=0`,
  );
  const asha = members.members.find((m) => m.role === 'restaurant_owner');

  const morning = await seedTemplate(host, { name: 'Morning', startTime: '09:00', endTime: '17:00', breakMinutes: 30, color: 'chart-1' });
  const evening = await seedTemplate(host, { name: 'Evening', startTime: '17:00', endTime: '23:00', color: 'chart-3' });
  const close = await seedTemplate(host, { name: 'Close', startTime: '22:00', endTime: '02:00', color: 'chart-4' });
  const prep = await seedTemplate(host, { name: 'Prep', startTime: '07:00', endTime: '12:00', color: 'chart-5' });
  const T = {
    morning: ['09:00', '17:00', morning, 30],
    evening: ['17:00', '23:00', evening, 0],
    close: ['22:00', '02:00', close, 0],
    prep: ['07:00', '12:00', prep, 0],
  } as const;
  const put = async (who: TeamMemberFixture, date: string, k: keyof typeof T, notes?: string) => {
    const [startTime, endTime, templateId, breakMinutes] = T[k];
    await seedShift(host, { businessUserId: who.id, date, startTime, endTime, templateId, breakMinutes, ...(notes ? { notes } : {}) });
  };

  const today = istKeyFromToday(0);
  for (const week of [-1, 0]) {
    const mon = istMonday(week);
    const d = (i: number) => plusDays(mon, i);
    const isToday = (i: number) => week === 0 && d(i) === today;
    for (const i of [0, 1, 2, 3, 4]) await put(ravi, d(i), 'morning');
    await put(priya, d(0), 'evening');
    await put(priya, d(1), 'close', 'Count the bar float before leaving');
    await put(priya, d(4), 'evening');
    await put(priya, d(5), 'evening');
    await put(arjun, d(1), 'prep');
    await put(arjun, d(2), 'prep');
    await put(arjun, d(4), 'close');
    await put(meera, d(0), 'morning');
    await put(meera, d(1), 'morning');
    await put(kabir, d(2), 'evening');
    await put(kabir, d(3), 'evening');
    if (asha) await seedShift(host, { businessUserId: asha.id, date: d(4), startTime: '10:00', endTime: '18:00', breakMinutes: 30 });
    if (week === 0) {
      // Today's column: two in, one not in yet.
      const i = [0, 1, 2, 3, 4, 5, 6].find(isToday);
      if (i !== undefined) {
        if (![0, 1, 4, 5].includes(i)) await put(priya, today, 'morning');
        if (![1, 2, 4].includes(i)) await put(arjun, today, 'evening');
        if (![0, 1].includes(i)) await seedShift(host, { businessUserId: meera.id, date: today, startTime: '12:00', endTime: '20:00', breakMinutes: 30 });
      }
    }
  }
  // Clocked in today: Ravi and Priya.
  await seedClockEntry(host, ravi.userId, { start: istAt(0, '08:55') });
  await seedClockEntry(host, priya.userId, { start: istAt(0, '08:58') });

  const mon = istMonday(0);
  await seedLeave(meera, host, { type: 'Annual', startDate: plusDays(mon, 5), endDate: plusDays(mon, 6), reason: 'Sister’s wedding in Pune' }, { by: host.call, decision: 'approve' });
  await seedLeave(arjun, host, { type: 'Personal', startDate: plusDays(mon, 5), endDate: plusDays(mon, 6), reason: 'Moving flats' });
  await seedLeave(priya, host, { type: 'Sick', startDate: plusDays(mon, 8), endDate: plusDays(mon, 9) });
  await seedLeave(ravi, host, { type: 'Annual', startDate: plusDays(mon, 15), endDate: plusDays(mon, 19), reason: 'Family trip to Kerala' });
  await seedLeave(arjun, host, { type: 'Unpaid', startDate: plusDays(mon, -4), endDate: plusDays(mon, -4) }, { by: host.call, decision: 'reject' });
  await host.call('POST', `/api/v1/business/${host.business.id}/team/${kabir.id}/suspend`, { reason: 'On leave until November' });

  // A second business with Team but without Scheduling.
  const host2 = await teamOwner('shots-rota-two', 'Chai Point', 'Rohan Das', real);
  return {
    ctx: { host, host2 },
    emails: { owner: host.email, manager: ravi.email, staff: priya.email, accountant: neha.email, owner2: host2.email },
  };
}

async function shoot(browser: Browser, list: Shot[], ctx: Ctx, email: string) {
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'Asia/Kolkata' });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await login(page, email);
  for (const shot of list) {
    for (const width of shot.widths) {
      if (!WIDTHS.includes(width)) continue;
      for (const theme of THEMES) {
        await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
        await page.emulateMedia({ colorScheme: theme });
        await shot.before?.(page);
        await page.goto(shot.path(ctx));
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await settle(page);
        if (!shot.before) {
          await page
            .waitForFunction(() => !document.querySelector('main [aria-busy="true"]'), undefined, { timeout: 20_000 })
            .catch(() => {});
        }
        try {
          await shot.act?.(page);
        } catch (error) {
          console.warn(`${shot.name} @${width}: ${String(error).split('\n')[0]}`);
        }
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${ROOT}${shot.name}-${width}-${theme}.png`, fullPage: shot.full === true });
        await page.keyboard.press('Escape').catch(() => {});
        if (shot.before) await page.unrouteAll({ behavior: 'ignoreErrors' });
      }
    }
  }
  await context.close();
}

test('team rota and leave screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only) for (const f of readdirSync(ROOT)) if (PHASE_C.test(f) && f.endsWith('.png')) rmSync(`${ROOT}${f}`);
  const { ctx, emails } = await seed();
  for (const who of ['owner', 'manager', 'staff', 'accountant', 'owner2'] as const) {
    const list = shots.filter((s) => s.as === who && (!only || only.some((o) => s.name.startsWith(o))));
    if (list.length === 0) continue;
    await shoot(browser, list, ctx, emails[who]);
  }
});
