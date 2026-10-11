import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { test, type Browser, type Page } from '@playwright/test';
import {
  acknowledgeDisclosure,
  assistantFixture,
  type AssistantFixture,
} from '../e2e/assistant-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';
import { apiSession } from '../e2e/catalog-fixtures';
import { seedTradingDay } from '../e2e/analytics-fixtures';

/**
 * Design-review screenshots of the assistant, phase B (assistant brief §6:
 * ai06 panel and hand-off, ai09 allowance, ai10 usage, ai16 settings) into
 * docs/frontend/design/screens/assistant-panel, at 375 and 1280, light and
 * dark. Needs the API with the fake AI provider (`AI_PROVIDER_FAKE=1`); run
 * BY FILE PATH so no other domain regenerates:
 *
 *   E2E_API_URL=http://localhost:3003 E2E_BASE_URL=http://localhost:5176 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts \
 *     tests/screens/assistant-panel.shots.ts
 *
 * Usage rows are seeded straight into the database (a month of turns), so
 * the usage page and the meter show real numbers from the real API; the
 * 80 % and 100 % states set the period counter itself.
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/assistant-panel/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 1280: 800, 1440: 900 };
const BOTH = [375, 1280] as const;

type Who = 'owner' | 'manager' | 'staff';
interface Shot {
  name: string;
  path: (f: AssistantFixture) => string;
  as: Who;
  /** Set the period counter before the shot (null = leave it). */
  used?: number | null;
  /** Set the shooter's own messages today (person limit states). */
  personToday?: number;
  act?: (page: Page, f: AssistantFixture, width: number) => Promise<void>;
  /** Override the widths (the docked panel starts at 1440). */
  widths?: readonly number[];
}

const dashboard = (f: AssistantFixture) => `${f.host.business.base}/dashboard`;
const reports = (f: AssistantFixture) => `${f.host.business.base}/dashboard/reports`;
const usage = (f: AssistantFixture) => `${f.host.business.base}/settings/assistant-usage`;
const features = (f: AssistantFixture) => `${f.host.business.base}/settings/features`;

// ── database (test-only) ──
async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** The current IST month key and its bounds. */
function monthIST(): { key: string; start: Date; end: Date } {
  const now = new Date(Date.now() + 5.5 * 3600_000);
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const start = new Date(Date.UTC(y, m, 1) - 5.5 * 3600_000);
  const end = new Date(Date.UTC(y, m + 1, 1) - 5.5 * 3600_000);
  return { key: `${y}-${String(m + 1).padStart(2, '0')}`, start, end };
}

async function userId(email: string): Promise<string> {
  return db(async (c) => {
    const r = await c.query<{ id: string }>('select id from users where email = $1', [email]);
    const row = r.rows[0];
    if (!row) throw new Error(`No seeded user ${email}`);
    return row.id;
  });
}

/** The period counter the seeded days add up to. */
let seededTotal = 0;

/** Twelve days of turns for the owner and the manager, and the period row. */
async function seedUsage(f: AssistantFixture): Promise<void> {
  const ownerId = await userId(f.host.email);
  const managerId = await userId(f.manager.email);
  const staffId = await userId(f.staff.email);
  const { key, start, end } = monthIST();
  const today = new Date(Date.now() + 5.5 * 3600_000);
  await db(async (c) => {
    for (let back = 0; back < 12; back++) {
      const day = new Date(today.getTime() - back * 86_400_000).toISOString().slice(0, 10);
      if (day.slice(0, 7) !== key) continue;
      const rows: [string, number][] = [
        [ownerId, 18 + ((back * 7) % 13)],
        [managerId, 6 + ((back * 5) % 9)],
        [staffId, back % 3 === 0 ? 4 : 0],
      ];
      for (const [uid, messages] of rows) {
        if (!messages) continue;
        await c.query(
          `insert into agent_usage_daily (id, restaurant_id, user_id, date, messages, prompt_tokens, completion_tokens, updated_at)
           values (gen_random_uuid()::text, $1, $2, $3::date, $4, $5, $6, now())
           on conflict (restaurant_id, user_id, date) do update set messages = $4, prompt_tokens = $5, completion_tokens = $6`,
          [f.host.business.id, uid, day, messages, messages * 2100, messages * 320],
        );
        seededTotal += messages;
      }
    }
    await c.query(
      `insert into ai_allowance_periods (id, restaurant_id, period_key, period_start, period_end, plan_limit, used, updated_at)
       values (gen_random_uuid()::text, $1, $2, $3, $4, 1000, $5, now())
       on conflict (restaurant_id, period_key) do update set used = $5, warned_80_at = now(), warned_100_at = now()`,
      [f.host.business.id, key, start, end, seededTotal],
    );
  });
}

async function setUsed(f: AssistantFixture, used: number): Promise<void> {
  const { key } = monthIST();
  await db((c) =>
    c.query(
      `update ai_allowance_periods set used = $3, warned_80_at = now(), warned_100_at = now()
       where restaurant_id = $1 and period_key = $2`,
      [f.host.business.id, key, used],
    ),
  );
}

async function setPersonToday(f: AssistantFixture, email: string, messages: number) {
  const uid = await userId(email);
  const day = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  await db((c) =>
    c.query(
      `insert into agent_usage_daily (id, restaurant_id, user_id, date, messages, updated_at)
       values (gen_random_uuid()::text, $1, $2, $3::date, $4, now())
       on conflict (restaurant_id, user_id, date) do update set messages = $4`,
      [f.host.business.id, uid, day, messages],
    ),
  );
}

// ── actions ──
async function openPanel(page: Page, width: number) {
  // A click before hydration follows the link to the full page.
  await page.waitForTimeout(1200);
  if (width >= 1024) {
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Assistant' })
      .click();
  } else {
    await page.getByTestId('assistant-launcher').click();
  }
  await page.getByTestId('assistant-panel').waitFor();
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(500);
}

async function askInPanel(page: Page, text: string) {
  const box = page
    .getByTestId('assistant-panel')
    .getByRole('textbox', { name: 'Message the assistant' });
  await box.fill(text);
  await box.press('Enter');
}

const shots: Shot[] = [
  {
    name: 'ai06a-panel-new',
    path: dashboard,
    as: 'owner',
    used: null,
    act: async (p, _f, w) => openPanel(p, w),
  },
  {
    name: 'ai06b-panel-answer',
    path: dashboard,
    as: 'owner',
    used: null,
    act: async (p, _f, w) => {
      await openPanel(p, w);
      await askInPanel(p, 'Which items are running low?');
      await p.getByTestId('message-actions').last().waitFor({ timeout: 20_000 });
      await p.waitForTimeout(500);
    },
  },
  {
    // Docked: the panel pushes the page (from 1440 px).
    name: 'ai06f-panel-docked',
    path: dashboard,
    as: 'owner',
    used: null,
    widths: [1440],
    act: async (p, _f, w) => {
      await openPanel(p, w);
      await askInPanel(p, 'Which items are running low?');
      await p.getByTestId('message-actions').last().waitFor({ timeout: 20_000 });
      await p.waitForTimeout(500);
    },
  },
  {
    name: 'ai06c-handoff-dashboard',
    path: dashboard,
    as: 'owner',
    used: null,
    act: async (p) => {
      const prompt = p.getByTestId('ask-prompt').first();
      await prompt.getByRole('textbox').fill('Which orders are still being prepared?');
      await prompt.getByRole('button', { name: 'Ask' }).click();
      await p.getByTestId('assistant-panel').waitFor();
      await p.getByTestId('message-actions').last().waitFor({ timeout: 20_000 });
      await p.waitForTimeout(500);
    },
  },
  {
    name: 'ai06d-handoff-reports',
    path: reports,
    as: 'owner',
    used: null,
    act: async (p) => {
      await p.getByRole('button', { name: 'Ask about this' }).click();
      await p
        .getByRole('textbox', { name: 'Ask about these reports' })
        .fill('Why did refunds go up?');
      await p.waitForTimeout(300);
    },
  },
  {
    name: 'ai06e-turn-too-large',
    path: dashboard,
    as: 'owner',
    used: null,
    act: async (p, _f, w) => {
      await openPanel(p, w);
      await askInPanel(p, 'Check everything for me');
      await p
        .getByTestId('turn-too-large')
        .waitFor({ timeout: 30_000 })
        .catch(() => {});
      await p.waitForTimeout(800);
      const jump = p.getByRole('button', { name: 'Jump to latest' });
      if (await jump.isVisible().catch(() => false)) await jump.click();
      await p.waitForTimeout(400);
    },
  },
  {
    name: 'ai09a-meter-80-owner',
    path: dashboard,
    as: 'owner',
    used: 812,
    act: async (p, _f, w) => openPanel(p, w),
  },
  {
    name: 'ai09b-meter-80-manager',
    path: dashboard,
    as: 'manager',
    used: 856,
    act: async (p, _f, w) => openPanel(p, w),
  },
  {
    name: 'ai09c-limit-reached-owner',
    path: dashboard,
    as: 'owner',
    used: 1000,
    act: async (p, _f, w) => openPanel(p, w),
  },
  {
    name: 'ai09d-limit-reached-staff',
    path: dashboard,
    as: 'staff',
    used: 1000,
    act: async (p, _f, w) => openPanel(p, w),
  },
  {
    name: 'ai09e-person-limit',
    path: dashboard,
    as: 'manager',
    used: null,
    personToday: 100,
    act: async (p, _f, w) => openPanel(p, w),
  },
  { name: 'ai10a-usage-business', path: usage, as: 'owner', used: null },
  { name: 'ai10b-usage-business-80', path: usage, as: 'owner', used: 836 },
  {
    name: 'ai10c-usage-me-manager',
    path: usage,
    as: 'manager',
    used: null,
  },
  { name: 'ai10d-usage-staff', path: usage, as: 'staff', used: null },
  {
    name: 'ai16-settings-assistant',
    path: features,
    as: 'owner',
    used: null,
    act: async (p) => {
      await p
        .getByTestId('assistant-settings')
        .scrollIntoViewIfNeeded()
        .catch(() => {});
      await p.locator('#assistant').evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await p.waitForTimeout(400);
    },
  },
];

async function login(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, email);
      break;
    } catch (error) {
      if (attempt >= 6) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);
}

async function shoot(browser: Browser, list: Shot[], f: AssistantFixture, email: string) {
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'Asia/Kolkata' });
  const signin = await context.newPage();
  await login(signin, email);
  await signin.close();
  for (const shot of list) {
    await setUsed(f, shot.used ?? seededTotal);
    await setPersonToday(f, email, shot.personToday ?? 3);
    for (const width of shot.widths ?? BOTH) {
      if (!shot.widths && !WIDTHS.includes(width)) continue;
      for (const theme of THEMES) {
        const page = await context.newPage();
        page.setDefaultTimeout(20_000);
        await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(shot.path(f));
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await settle(page);
        try {
          await shot.act?.(page, f, width);
        } catch (error) {
          console.warn(`${shot.name} @${width}: ${String(error).split('\n')[0]}`);
        }
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${ROOT}${shot.name}-${width}-${theme}.png` });
        await page.close();
      }
    }
  }
  await context.close();
}

test('assistant panel screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only)
    for (const name of readdirSync(ROOT))
      if (/^ai\d/.test(name) && name.endsWith('.png')) rmSync(`${ROOT}${name}`);
  const f = await assistantFixture(`shots-aip-${Date.now()}`);
  // A trading day behind the panel, so the dashboard is a real one.
  await seedTradingDay(f.host, { light: true }).catch((e: unknown) =>
    console.warn('seed trading day:', String(e)),
  );
  // Pro for the month (not the 150-message trial): an active admin comp.
  await db((c) =>
    c.query(
      `update subscriptions set plan_id = (select id from subscription_plans where slug = 'pro'),
         status = 'active', source = 'admin', comp_until = now() + interval '30 days',
         trial_end = null
       where restaurant_id = $1 and status in ('trialing', 'active', 'past_due', 'on_hold')`,
      [f.host.business.id],
    ),
  );
  await db((c) =>
    c.query(
      `update restaurants set enabled_features = array(select distinct unnest(enabled_features || $2::text[])) where id = $1`,
      [f.host.business.id, ['ai-assistant']],
    ),
  );
  // Everyone shot has read the notice, so the panels show the allowance
  // states and not the disclosure (that is phase A's ai05).
  await acknowledgeDisclosure(f.host.call, f.host.business.id);
  for (const m of [f.manager, f.staff]) {
    await acknowledgeDisclosure(await apiSession(m.email), f.host.business.id);
  }
  await seedUsage(f);
  const emails: Record<Who, string> = {
    owner: f.host.email,
    manager: f.manager.email,
    staff: f.staff.email,
  };
  for (const who of ['owner', 'manager', 'staff'] as const) {
    const batch = shots.filter(
      (s) => s.as === who && (!only || only.some((o) => s.name.startsWith(o))),
    );
    if (batch.length) await shoot(browser, batch, f, emails[who]);
  }
});
