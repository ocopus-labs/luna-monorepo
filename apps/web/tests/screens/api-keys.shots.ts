import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { test, type Page } from '@playwright/test';
import { apiSession, member, type Owner } from '../e2e/catalog-fixtures';
import { restaurantOwner } from '../e2e/orders-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of Settings › API keys (ai11–ai15,
 * docs/frontend/design/screens/api-keys): the list, create, reveal once,
 * inactive keys, the cap, activity, the plan and role states, at 375 and
 * 1280, light and dark. Runs against a local API with MAIL_DELIVERY=off.
 *
 *   SHOTS=k01,k04 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts tests/screens/api-keys.shots.ts
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/api-keys/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 1280: 800 };
const DAY = 86_400_000;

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

/** The business's live row on Enterprise (API access), as an admin comp would. */
async function onPlan(businessId: string, slug: 'enterprise' | 'pro'): Promise<void> {
  await db((c) =>
    c.query(
      `update subscriptions set plan_id = (select id from subscription_plans where slug = $2),
         source = 'admin', comp_until = now() + interval '30 days'
       where restaurant_id = $1 and status in ('trialing', 'active', 'past_due', 'on_hold')`,
      [businessId, slug],
    ),
  );
}

async function setExpiry(keyId: string, sql: string): Promise<void> {
  await db((c) => c.query(`update api_keys set expires_at = ${sql} where id = $1`, [keyId]));
}

const keysPath = (host: Owner) => `/api/v1/business/${host.business.id}/api-keys`;
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();

interface Created {
  key: string;
  apiKey: { id: string };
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

interface State {
  name: string;
  as: 'owner' | 'manager' | 'staff' | 'empty';
  /** Section to scroll into view, or a full-page shot. */
  section?: string;
  full?: boolean;
  act?: (page: Page) => Promise<void>;
}

async function openCreate(page: Page, name: string) {
  await page.getByTestId('create-key').first().click();
  const dialog = page.getByTestId('create-key-dialog');
  await dialog.getByPlaceholder('Tally sync').fill(name);
  await dialog.getByText('Orders', { exact: true }).click();
  await dialog.getByText('Menu', { exact: true }).click();
  return dialog;
}

test('api keys screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only) for (const f of readdirSync(ROOT)) if (f.endsWith('.png')) rmSync(`${ROOT}${f}`);

  // Enterprise before any business-scoped call, so no cache holds the old plan.
  const host = await restaurantOwner('shots-keys', 'Masala Junction');
  await onPlan(host.business.id, 'enterprise');
  const manager = await member(host, 'shots-keys-mgr', 'manager');
  const staff = await member(host, 'shots-keys-staff', 'staff');
  const managerCall = await apiSession(manager.email);
  const empty = await restaurantOwner('shots-keys-empty', 'Chai Point Koramangala');
  await onPlan(empty.business.id, 'enterprise');

  const mint = (call: Owner['call'], host_: Owner, body: Record<string, unknown>) =>
    call<Created>('POST', keysPath(host_), { expiresAt: inDays(90), ...body });

  // Working keys.
  const tally = await mint(host.call, host, {
    name: 'Tally sync',
    scopes: ['orders', 'payments'],
    permissions: ['operations:read', 'billing:read_invoice'],
  });
  await setExpiry(tally.apiKey.id, `now() + interval '5 days'`);
  await mint(host.call, host, {
    name: 'Owner automation',
    scopes: ['orders', 'menu', 'payments', 'inventory', 'destructive'],
    permissions: [
      'operations:read',
      'operations:update',
      'catalog:read',
      'catalog:update',
      'billing:read_invoice',
      'billing:process_payment',
      'inventory:read',
    ],
    expiresAt: inDays(300),
  });
  const legacy = await mint(host.call, host, {
    name: 'Old POS bridge',
    scopes: ['orders'],
    permissions: ['operations:read', 'operations:update'],
  });
  await setExpiry(legacy.apiKey.id, 'null');
  await mint(managerCall, host, {
    name: 'Floor tablet',
    scopes: ['orders', 'tables'],
    permissions: ['operations:read', 'operations:update', 'scheduling:read'],
    expiresAt: inDays(30),
  });
  // Inactive keys: revoked, rotated (and its replacement revoked), expired.
  const zapier = await mint(host.call, host, {
    name: 'Zapier test',
    scopes: ['menu'],
    permissions: ['catalog:read'],
  });
  await host.call('DELETE', `${keysPath(host)}/${zapier.apiKey.id}`);
  const site = await mint(host.call, host, {
    name: 'Website orders',
    scopes: ['orders'],
    permissions: ['operations:read'],
  });
  const rotated = await host.call<Created>('POST', `${keysPath(host)}/${site.apiKey.id}/rotate`);
  await host.call('DELETE', `${keysPath(host)}/${rotated.apiKey.id}`);
  const pilot = await mint(host.call, host, {
    name: 'Pilot import',
    scopes: ['inventory'],
    permissions: ['inventory:read'],
  });
  await setExpiry(pilot.apiKey.id, `now() - interval '3 days'`);

  const states: State[] = [
    { name: 'k01-list', as: 'owner', full: true },
    {
      name: 'k02-create-read-only',
      as: 'owner',
      act: async (p) => {
        await openCreate(p, 'Menu board sync');
      },
    },
    {
      name: 'k03-create-write-destructive',
      as: 'owner',
      act: async (p) => {
        const d = await openCreate(p, 'Back-office bot');
        await d.getByRole('radio', { name: 'Read and write' }).click();
        await d.getByText('Destructive actions', { exact: true }).click();
        await d.getByText('Destructive actions', { exact: true }).scrollIntoViewIfNeeded();
      },
    },
    {
      name: 'k04-create-custom',
      as: 'owner',
      act: async (p) => {
        const d = await openCreate(p, 'Kitchen display');
        await d.getByRole('radio', { name: 'Custom' }).click();
      },
    },
    {
      name: 'k05-reveal-once',
      as: 'owner',
      act: async (p) => {
        const d = await openCreate(p, `Reveal ${Math.random().toString(36).slice(2, 6)}`);
        await d.getByTestId('create-key-submit').click();
        await p.getByTestId('reveal-dialog').waitFor();
      },
    },
    {
      name: 'k06-reveal-not-copied',
      as: 'owner',
      act: async (p) => {
        const d = await openCreate(p, `Unsaved ${Math.random().toString(36).slice(2, 6)}`);
        await d.getByTestId('create-key-submit').click();
        const r = p.getByTestId('reveal-dialog');
        await r.waitFor();
        await r.getByRole('button', { name: 'I’ve copied it' }).click();
        await r.getByRole('button', { name: 'Close anyway' }).scrollIntoViewIfNeeded();
      },
    },
    { name: 'k07-inactive', as: 'owner', section: 'inactive-keys' },
    { name: 'k08-activity', as: 'owner', section: 'key-activity' },
    { name: 'k09-mcp-connect', as: 'owner', section: 'mcp' },
    { name: 'k10-manager', as: 'manager', full: true },
    { name: 'k11-empty', as: 'empty', full: true },
    { name: 'k12-role-staff', as: 'staff' },
  ];

  const run = async (email: string, list: State[], tenant: Owner) => {
    if (!list.some((s) => !only || only.some((o) => s.name.startsWith(o)))) return;
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    await login(page, email);
    for (const state of list) {
      if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
      for (const width of WIDTHS) {
        for (const theme of THEMES) {
          // Reveal states create a key each time; revoke extras to stay under the cap.
          if (state.name.startsWith('k05') || state.name.startsWith('k06'))
            await trimToFour(tenant);
          await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
          await page.emulateMedia({ colorScheme: theme });
          await page.goto(`${tenant.business.base}/settings/api-keys`);
          await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
          await settle(page);
          await state.act?.(page);
          if (state.section) {
            await page.locator(`#${state.section}`).scrollIntoViewIfNeeded();
            await page.evaluate(
              (id) => document.getElementById(id)?.scrollIntoView({ block: 'start' }),
              state.section,
            );
          }
          await page.waitForTimeout(500);
          await page.screenshot({
            path: `${ROOT}${state.name}-${width}-${theme}.png`,
            fullPage: state.full === true,
          });
          await page.keyboard.press('Escape').catch(() => {});
        }
      }
    }
    await context.close();
  };

  /** Remove the keys the reveal states made (test-only), so the owner is back to four usable keys. */
  async function trimToFour(tenant: Owner) {
    await db(async (c) => {
      await c.query(
        `delete from audit_logs where restaurant_id = $1 and resource = 'api_key'
           and details->>'name' ~ '^(Reveal|Unsaved) '`,
        [tenant.business.id],
      );
      await c.query(
        `delete from api_keys where restaurant_id = $1 and name ~ '^(Reveal|Unsaved) '`,
        [tenant.business.id],
      );
    });
  }

  await run(
    host.email,
    states.filter((s) => s.as === 'owner'),
    host,
  );
  // The cap: a fifth usable key (expired ones don't count).
  if (!only || only.some((o) => 'k13-cap-reached'.startsWith(o))) {
    await trimToFour(host);
    await mint(host.call, host, {
      name: 'Delivery partner',
      scopes: ['delivery'],
      permissions: ['operations:read'],
      expiresAt: inDays(60),
    });
    await run(host.email, [{ name: 'k13-cap-reached', as: 'owner' }], host);
  }
  await run(
    manager.email,
    states.filter((s) => s.as === 'manager'),
    host,
  );
  await run(
    empty.email,
    states.filter((s) => s.as === 'empty'),
    empty,
  );
  await run(
    staff.email,
    states.filter((s) => s.as === 'staff'),
    host,
  );

  // Below Enterprise: keys stay listed and revocable, Create is gone.
  if (!only || only.some((o) => 'k14-below-enterprise'.startsWith(o))) {
    await onPlan(host.business.id, 'pro');
    // The API reuses a business's plan answer for up to a minute.
    await new Promise((r) => setTimeout(r, 65_000));
    await run(host.email, [{ name: 'k14-below-enterprise', as: 'owner', full: true }], host);
  }
});
