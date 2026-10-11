import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { acknowledgeDisclosure, assistantFixture, type AssistantFixture } from '../e2e/assistant-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of the assistant, phase A (assistant brief §6,
 * ai01–ai05, ai07, ai08) into docs/frontend/design/screens/assistant, at 375
 * and 1280, light and dark. Needs the API with the fake AI provider
 * (`AI_PROVIDER_FAKE=1`); run BY FILE PATH so no other domain regenerates:
 *
 *   E2E_API_URL=http://localhost:3003 E2E_BASE_URL=http://localhost:5176 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts \
 *     tests/screens/assistant.shots.ts
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/assistant/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 1280: 800 };
const BOTH = [375, 1280] as const;

type Who = 'owner' | 'manager' | 'accountant';
interface Shot {
  name: string;
  path: (f: AssistantFixture) => string;
  as: Who;
  act?: (page: Page, f: AssistantFixture) => Promise<void>;
}

const base = (f: AssistantFixture) => `${f.host.business.base}/assistant`;
const fresh = (f: AssistantFixture) => `${base(f)}/new`;

async function ask(page: Page, text: string) {
  const box = page.getByRole('textbox', { name: 'Message the assistant' });
  await box.fill(text);
  await box.press('Enter');
  await page.waitForURL(/\/assistant\/[0-9a-f-]{20,}/, { timeout: 15_000 });
}

/** A chat stream that never ends, for the "tool running" state. */
async function liveToolStream(page: Page) {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/chat')) return original(input, init);
      const enc = new TextEncoder();
      const chunks = [
        { type: 'start', messageId: 'live' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c1', toolName: 'get-low-stock-alerts', dynamic: true },
        { type: 'tool-input-available', toolCallId: 'c1', toolName: 'get-low-stock-alerts', input: {}, dynamic: true },
      ];
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const c of chunks) controller.enqueue(enc.encode(`data: ${JSON.stringify(c)}\n\n`));
        },
      });
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    };
  });
}

const shots: Shot[] = [
  { name: 'ai01-home-empty', path: fresh, as: 'owner' },
  {
    name: 'ai05-consent',
    path: fresh,
    as: 'manager',
    act: async (p) => {
      await p.getByRole('checkbox', { name: 'I understand' }).check();
    },
  },
  {
    name: 'ai02-streaming',
    path: fresh,
    as: 'owner',
    act: async (p) => {
      await ask(p, 'Give me a slow walkthrough of how service went yesterday');
      await p.waitForTimeout(2500);
    },
  },
  {
    name: 'ai03a-tool-running',
    path: fresh,
    as: 'owner',
    act: async (p) => {
      await liveToolStream(p);
      await p.reload();
      await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
      await settle(p);
      await ask(p, 'Which items are running low?');
      await p.waitForTimeout(800);
    },
  },
  {
    name: 'ai03b-tool-done',
    path: fresh,
    as: 'owner',
    act: async (p) => {
      await ask(p, 'Which items are running low?');
      await p.getByTestId('message-actions').last().waitFor({ timeout: 20_000 });
      await p.getByTestId('tool-steps').getByRole('button').first().click();
      await p.waitForTimeout(300);
    },
  },
  {
    name: 'ai04a-awaiting-approval',
    path: fresh,
    as: 'owner',
    act: async (p) => {
      await ask(p, 'Cancel order ORD-1043, the guest left');
      await p.getByTestId('approval-card').waitFor({ timeout: 20_000 });
      await p.waitForTimeout(400);
    },
  },
  {
    name: 'ai04b-two-approvals',
    path: fresh,
    as: 'owner',
    act: async (p) => {
      await ask(p, 'Cancel orders ORD-1 and ORD-2');
      await p.getByTestId('approval-card').nth(1).waitFor({ timeout: 20_000 });
      await p.getByRole('button', { name: "Don't do it" }).first().click();
      await p.waitForTimeout(400);
    },
  },
  {
    name: 'ai04c-approved-failed',
    path: fresh,
    as: 'owner',
    act: async (p) => {
      await ask(p, 'Cancel order ORD-1043, the guest left');
      const card = p.getByTestId('approval-card');
      await card.waitFor({ timeout: 20_000 });
      await card.getByRole('button', { name: 'Mark order ORD-1043 as cancelled' }).click();
      await p.getByTestId('approval-row').first().waitFor({ timeout: 20_000 });
      await p.getByTestId('message-actions').last().waitFor({ timeout: 20_000 });
    },
  },
  {
    name: 'ai08a-provider-down',
    path: fresh,
    as: 'owner',
    act: async (p) => {
      await p.route('**/agent/status', (r) =>
        r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ready: false,
            code: 'NO_PROVIDER',
            message: 'No AI provider is enabled.',
            canManage: true,
          }),
        }),
      );
      await p.reload();
      await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
      await settle(p);
    },
  },
  {
    name: 'ai08b-provider-error-mid-answer',
    path: fresh,
    as: 'owner',
    act: async (p) => {
      await ask(p, 'Simulate a provider error please');
      await p.getByTestId('interrupted').first().waitFor({ timeout: 20_000 });
    },
  },
  {
    name: 'ai08c-hydrate-error',
    path: (f) => `${base(f)}/00000000-0000-4000-8000-000000000001`,
    as: 'owner',
    act: async (p, f) => {
      await p.route((url) => /\/agent\/sessions\/[^/]+$/.test(url.pathname), (r) =>
        r.request().method() === 'GET'
          ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"statusCode":500,"message":["Boom"]}' })
          : r.continue(),
      );
      await p.goto(`${base(f)}/00000000-0000-4000-8000-000000000002`);
      await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
      await settle(p);
    },
  },
  {
    name: 'ai08d-session-not-found',
    path: (f) => `${base(f)}/00000000-0000-4000-8000-000000000003`,
    as: 'owner',
  },
  {
    name: 'ai08e-grace-read-only',
    path: fresh,
    as: 'owner',
    act: async (p) => {
      await p.route('**/agent/status', async (r) => {
        const res = await r.fetch();
        const json = (await res.json()) as Record<string, unknown>;
        await r.fulfill({ response: res, json: { ...json, writes: 'grace_readonly' } });
      });
      await p.reload();
      await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
      await settle(p);
    },
  },
  { name: 'ai08f-refused-role', path: base, as: 'accountant' },
  { name: 'ai07-sessions', path: base, as: 'owner' },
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
    for (const width of BOTH) {
      if (!WIDTHS.includes(width)) continue;
      for (const theme of THEMES) {
        // A fresh page per shot: init scripts and routes never leak.
        const page = await context.newPage();
        page.setDefaultTimeout(20_000);
        await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(shot.path(f));
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await settle(page);
        try {
          await shot.act?.(page, f);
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

test('assistant screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only) for (const name of readdirSync(ROOT)) if (/^ai\d/.test(name) && name.endsWith('.png')) rmSync(`${ROOT}${name}`);
  const f = await assistantFixture(`shots-ai-${Date.now()}`);
  await acknowledgeDisclosure(f.host.call, f.host.business.id);
  const emails: Record<Who, string> = {
    owner: f.host.email,
    manager: f.manager.email,
    accountant: f.accountant.email,
  };
  for (const who of ['owner', 'manager', 'accountant'] as const) {
    const batch = shots.filter((s) => s.as === who && (!only || only.some((o) => s.name.startsWith(o))));
    if (batch.length) await shoot(browser, batch, f, emails[who]);
  }
});
