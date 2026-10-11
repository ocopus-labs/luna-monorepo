import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { Business, Owner } from '../e2e/catalog-fixtures';
import { restaurantOwner } from '../e2e/orders-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of Razorpay AutoPay for new subscribers
 * (docs/frontend/design/screens/billing-razorpay): the plans page with plans
 * on sale, the AutoPay review step, the processing screen, success, an
 * unapproved AutoPay, the billing page on AutoPay, and a trial conversion
 * approved for the trial end. 375 and 1280, light and dark.
 *
 * Runs against a local API with BILLING_GATEWAY=fake (never Razorpay): the
 * fake signs its webhooks and the real pipeline applies them. The plans need
 * Razorpay plan ids (the plan sync).
 *
 *   E2E_BASE_URL=http://localhost:5183 pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts tests/screens/billing-razorpay.shots.ts
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/billing-razorpay/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 1280: 800 };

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
  full?: boolean;
  section?: string;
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
        await page.waitForTimeout(600);
        await page.screenshot({
          path: `${ROOT}${shot.name}-${width}-${theme}.png`,
          fullPage: shot.full === true,
        });
      }
    }
  }
}

const monthly = async (page: Page) => {
  await page.locator('[data-plan="growth"]').waitFor();
  const radio = page.getByRole('radio', { name: 'Monthly' });
  if (await radio.count()) await radio.click();
};

/** Open the AutoPay review for Growth (a reused checkout within the hold). */
const review = async (page: Page) => {
  await monthly(page);
  await page
    .locator('[data-plan="growth"]')
    .getByRole('button', { name: /Choose Growth/ })
    .click();
  await page.getByRole('dialog').getByText('AutoPay, every month').waitFor();
};

/** Approve in the fake's test panel and land on the result page. */
async function approve(page: Page, base: string) {
  await page.goto(`${base}/settings/billing`);
  await settle(page);
  await review(page);
  await page.getByRole('button', { name: /^Approve ₹/ }).click();
  await page.getByRole('button', { name: 'Approve AutoPay' }).click();
  await page.waitForURL(/\/dashboard\/subscriptions\/result/);
  return page.url();
}

test('billing razorpay screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  mkdirSync(ROOT, { recursive: true });
  if (!only) for (const f of readdirSync(ROOT)) if (f.endsWith('.png')) rmSync(`${ROOT}${f}`);

  // First business: the owner's trial. Two more start on Free.
  const host = await restaurantOwner('shots-rzp', 'Masala Junction');
  const browse = await secondRestaurant(host, 'Chai Point Indiranagar');
  const buyer = await secondRestaurant(host, 'Dosa Corner Jayanagar');

  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await login(page, host.email);

  const billing = (b: Business) => `${b.base}/settings/billing`;
  await shoot(page, [
    { name: 'r01-plans-on-sale', path: billing(browse), section: 'plans-section', act: monthly },
    { name: 'r02-autopay-review', path: billing(browse), act: review },
    {
      name: 'r04-autopay-declined',
      path: billing(browse),
      act: async (p) => {
        await review(p);
        await p.getByRole('button', { name: /^Approve ₹/ }).click();
        await p.getByRole('button', { name: 'Decline' }).click();
        await p.getByRole('dialog').getByText('AutoPay wasn’t approved').waitFor();
      },
    },
  ]);

  // Processing: a checkout that's open but not yet confirmed by Razorpay.
  await shoot(page, [
    {
      name: 'r03-processing',
      path: `/dashboard/subscriptions/result?business=${encodeURIComponent(browse.id)}&plan=growth&from=checkout`,
      act: async (p) => {
        await p.getByText(/Confirming the plan for/).waitFor();
      },
    },
  ]);

  // Success: approve once, then the result and the billing page on AutoPay.
  let resultUrl = '';
  if (wanted('r05') || wanted('r06')) {
    resultUrl = await approve(page, buyer.base);
    await expect(page.getByText(/is on Growth/)).toBeVisible({ timeout: 60_000 });
  }
  await shoot(page, [
    {
      name: 'r05-success',
      path: resultUrl || '/dashboard/billing',
      act: async (p) => {
        await p.getByText(/is on Growth/).waitFor({ timeout: 60_000 });
      },
    },
    { name: 'r06-billing-autopay', path: billing(buyer), full: true },
  ]);

  // Trial conversion: approve now, first debit at the trial end.
  let trialResult = '';
  if (wanted('r07') || wanted('r08')) {
    trialResult = await approve(page, host.business.base);
    await expect(page.getByText('AutoPay approved')).toBeVisible({ timeout: 60_000 });
  }
  await shoot(page, [
    {
      name: 'r07-trial-approved',
      path: trialResult || '/dashboard/billing',
      act: async (p) => {
        await p.getByText('AutoPay approved').first().waitFor({ timeout: 60_000 });
      },
    },
    { name: 'r08-billing-trial-approved', path: billing(host.business), full: true },
  ]);
  await context.close();
});
