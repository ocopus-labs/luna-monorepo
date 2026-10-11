import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { test, type Page } from '@playwright/test';
import { setFeature, type Business, type Owner } from '../e2e/catalog-fixtures';
import { restaurantOwner } from '../e2e/orders-fixtures';
import { demote, signInAdmin, superAdmin } from '../e2e/admin-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of plans v2 (docs/frontend/design/screens/
 * plans-v2): the business plans page on Free (yearly and monthly) and on the
 * Pro trial, Settings › Features on Free with one pick, the full-analytics
 * locked states, and the admin plan list and a v2 plan's editor. 375 and
 * 1280, light and dark. Runs against a local API with BILLING_GATEWAY=fake.
 *
 *   SHOTS=v01,v04 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts tests/screens/plans-v2.shots.ts
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/plans-v2/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 1280: 800 };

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

/** A second restaurant for the same owner: the trial is used, so it starts on Free. */
async function secondRestaurant(host: Owner, name: string): Promise<Business> {
  const created = await host.call<{ business?: Business } & Partial<Business>>(
    'POST',
    '/api/v1/business',
    {
      name,
      type: 'restaurant',
      address: { country: 'IN', city: 'Bengaluru', state: 'KA' },
      contact: { phone: '+919800000000' },
      settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
    },
  );
  const b = (created.business ?? created) as Business;
  return { id: b.id, slug: b.slug, type: b.type, name, base: `/${b.type}/${b.slug}` };
}

interface Shot {
  name: string;
  path: string;
  /** An element id to scroll to the top, or a full-page shot. */
  section?: string;
  full?: boolean;
  act?: (page: Page) => Promise<void>;
}

const only = process.env.SHOTS?.split(',');
const wanted = (name: string) => !only || only.some((prefix) => name.startsWith(prefix));

async function shoot(page: Page, shots: Shot[]) {
  for (const shot of shots) {
    if (!wanted(shot.name)) continue;
    for (const width of WIDTHS) {
      for (const theme of THEMES) {
        await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(shot.path);
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await settle(page);
        await shot.act?.(page);
        if (shot.section) {
          await page.evaluate(
            (id) => document.getElementById(id)?.scrollIntoView({ block: 'start' }),
            shot.section,
          );
        }
        await page.waitForTimeout(500);
        await page.screenshot({
          path: `${ROOT}${shot.name}-${width}-${theme}.png`,
          fullPage: shot.full === true,
        });
      }
    }
  }
}

const monthly = async (page: Page) => {
  await page.getByRole('radio', { name: 'Monthly' }).click();
};
const plansReady = async (page: Page) => {
  await page.locator('[data-plan="growth"]').waitFor();
};

test('plans v2 screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  mkdirSync(ROOT, { recursive: true });
  if (!only) for (const f of readdirSync(ROOT)) if (f.endsWith('.png')) rmSync(`${ROOT}${f}`);

  // The first business gets the owner's Pro trial; the second starts on Free.
  const host = await restaurantOwner('shots-plans', 'Masala Junction');
  const free = await secondRestaurant(host, 'Chai Point Indiranagar');
  const freeOwner: Owner = { ...host, business: free };
  // One Free pick in use: "1 of 2 picks used: coupons".
  await setFeature(freeOwner, 'coupons', true);

  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await login(page, host.email);

  await shoot(page, [
    { name: 'v01-billing-free', path: `${free.base}/settings/billing`, full: true, act: plansReady },
    {
      name: 'v02-plans-free-yearly',
      path: `${free.base}/settings/billing`,
      section: 'plans-section',
      act: plansReady,
    },
    {
      name: 'v03-plans-free-monthly',
      path: `${free.base}/settings/billing`,
      section: 'plans-section',
      act: async (p) => {
        await plansReady(p);
        await monthly(p);
      },
    },
    {
      name: 'v04-billing-pro-trial',
      path: `${host.business.base}/settings/billing`,
      full: true,
      act: plansReady,
    },
    { name: 'v05-features-free-picks', path: `${free.base}/settings/features`, full: true },
  ]);
  // Both picks in use: a third offers the swap.
  if (wanted('v06')) await setFeature(freeOwner, 'reservations', true);
  await shoot(page, [
    {
      name: 'v06-features-free-swap',
      path: `${free.base}/settings/features`,
      act: async (p) => {
        await p.locator('[data-feature="expenses"]').getByRole('switch').click();
        await p.getByRole('alertdialog').or(p.getByRole('dialog')).first().waitFor();
      },
    },
    { name: 'v07-analytics-free', path: `${free.base}/dashboard/analytics`, full: true },
    { name: 'v08-reports-free', path: `${free.base}/dashboard/reports`, full: true },
  ]);
  await context.close();

  // The admin plan list and a v2 plan's editor.
  if (wanted('v09') || wanted('v10')) {
    // The console opens only for a super admin with two-step verification.
    const operator = await superAdmin('shots-plans-admin', 'Meera Iyer');
    try {
      const growth = await db(async (c) => {
        const r = await c.query<{ id: string }>(
          "select id from subscription_plans where slug = 'growth' limit 1",
        );
        return r.rows[0]?.id ?? null;
      });
      const admin = await browser.newContext({ reducedMotion: 'reduce' });
      const adminPage = await admin.newPage();
      adminPage.setDefaultTimeout(30_000);
      await signInAdmin(adminPage, operator);
      await shoot(adminPage, [
        { name: 'v09-admin-plans', path: '/admin/plans', full: true },
        ...(growth
          ? [{ name: 'v10-admin-plan-growth', path: `/admin/plans/${growth}`, full: true }]
          : []),
      ]);
      await admin.close();
    } finally {
      await demote(operator.email);
    }
  }
});
