import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const ROUTES = ['/', '/pricing', '/contact', '/privacy', '/terms', '/404'];

async function axe(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  return results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
}

test.describe('accessibility (axe, WCAG 2.2 AA)', () => {
  for (const route of ROUTES) {
    test(`${route} has no serious or critical violations`, async ({ page }) => {
      await page.goto(route);
      const v = await axe(page);
      expect(v.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    });
  }

  test('the home page with every demo hydrated has no violations', async ({ page }) => {
    await page.goto('/');
    for (const id of ['beat-pos', 'beat-kds', 'beat-tables', 'beat-qr']) {
      await page.locator(`#${id} [data-demo]`).scrollIntoViewIfNeeded();
      await expect(page.locator(`#${id} [data-demo]`)).toHaveClass(/is-live/);
    }
    expect(await axe(page)).toEqual([]);
  });
});

test.describe('one restaurant, four demos (M4)', () => {
  test('a counter order lands on the pass and turns its table ordered', async ({ page }) => {
    await page.goto('/');
    const pos = page.locator('#beat-pos [data-demo]');
    await pos.scrollIntoViewIfNeeded();
    await expect(pos).toHaveClass(/is-live/);
    await pos.getByRole('button', { name: /Add Paneer tikka/ }).click();
    // 120 + 60 + 260 = 440, + 2.5 % CGST + 2.5 % SGST per line = 462.
    await expect(pos.locator('dd').getByText('₹462.00')).toBeVisible();
    await pos.getByRole('button', { name: 'Send to kitchen' }).click();
    await expect(pos.getByText('KOT #42 sent.')).toBeVisible();

    const kds = page.locator('#beat-kds [data-demo]');
    await kds.scrollIntoViewIfNeeded();
    await expect(kds).toHaveClass(/is-live/);
    await expect(kds.getByText('#42')).toBeVisible();
    await expect(page.locator('.trail')).toContainText('KOT #42');

    const floor = page.locator('#beat-tables [data-demo]');
    await floor.scrollIntoViewIfNeeded();
    await expect(floor.getByRole('button', { name: /Table T2, 2 seats, Ordered/ })).toBeVisible();
  });

  test('a guest QR order reaches the kitchen; a walk-in can be seated', async ({ page }) => {
    await page.goto('/#beat-qr');
    const qr = page.locator('#beat-qr [data-demo]');
    await expect(qr).toHaveClass(/is-live/);
    await qr.getByRole('button', { name: /Scan T4/ }).click();
    await qr.getByRole('button', { name: /Add Masala dosa/ }).click();
    await qr.getByRole('button', { name: /Add Lime soda/ }).click();
    await qr.getByRole('button', { name: /Place order/ }).click();
    await expect(qr.getByText('Sent to the kitchen', { exact: true })).toBeVisible();

    const kds = page.locator('#beat-kds [data-demo]');
    await kds.scrollIntoViewIfNeeded();
    await expect(kds.getByText('Guest QR')).toBeVisible();

    const floor = page.locator('#beat-tables [data-demo]');
    await floor.scrollIntoViewIfNeeded();
    await expect(floor.getByRole('button', { name: /Table T4, 4 seats, Ordered/ })).toBeVisible();
    await floor.getByRole('button', { name: /Table T10, 4 seats, Free/ }).click();
    await floor.getByRole('button', { name: 'Seat 4' }).click();
    await expect(floor.getByRole('button', { name: /Table T10, 4 seats, Seated/ })).toBeVisible();
  });

  test('the late ticket is shown, and the kitchen can complete it', async ({ page }) => {
    await page.goto('/#beat-kds');
    const kds = page.locator('#beat-kds [data-demo]');
    await expect(kds.getByText('Late').first()).toBeVisible();
    const before = await kds.locator('.kot').count();
    await kds.locator('.kot').first().getByRole('button', { name: 'Complete' }).click();
    await expect(kds.locator('.kot')).toHaveCount(before - 1);
  });
});

test.describe('lite mode and reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('demos wait for "Tap to try", then work', async ({ page }) => {
    await page.goto('/#beat-pos');
    const pos = page.locator('#beat-pos [data-demo]');
    await expect(page.locator('html')).toHaveAttribute('data-lite', '');
    await expect(pos).not.toHaveClass(/is-live/);
    await pos.getByRole('button', { name: 'Tap to try' }).click();
    await expect(pos).toHaveClass(/is-live/);
    await pos.getByRole('button', { name: /Add Veg thali/ }).click();
    await expect(pos.getByText('3 items')).toBeVisible();
  });
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  for (const route of ROUTES) {
    test(`${route} is complete`, async ({ page }) => {
      await page.goto(route);
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.locator('a[data-cta]').first()).toHaveAttribute('href', /\/register\?plan=\w+&src=/);
    });
  }
  test('the hero ticket is printed and the demos show their resting state', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.kot-feed').getByText('KOT #0042')).toBeVisible();
    await expect(page.locator('.kot-feed')).toBeInViewport();
    await expect(page.locator('#beat-pos').getByText('Subtotal', { exact: true })).toBeVisible();
    await expect(page.locator('#beat-kds').getByText('Late').first()).toBeVisible();
  });
});

test.describe('pricing revalidation', () => {
  test('a changed price is replaced in place and logged as stale', async ({ page }) => {
    const events: string[] = [];
    await page.exposeFunction('__ev', (n: string) => events.push(n));
    await page.addInitScript(() =>
      document.addEventListener('mkt:track', (e) => (window as unknown as { __ev: (n: string) => void }).__ev((e as CustomEvent).detail.name)),
    );
    await page.route('**/api/v1/subscription/plans', (route) =>
      route.fulfill({
        json: {
          plans: [
            { slug: 'free', displayName: 'Free', priceMonthly: '0.00', currency: 'INR', maxTeamMembers: 2, maxOrdersPerMonth: 100, sortOrder: 0 },
            { slug: 'pro', displayName: 'Pro', priceMonthly: '2999.00', currency: 'INR', maxTeamMembers: null, maxOrdersPerMonth: null, sortOrder: 1 },
          ],
          pricesTaxExclusive: true,
          gstRatePercent: 18,
          trial: { days: 14, planSlug: 'pro' },
        },
      }),
    );
    await page.goto('/pricing');
    const state = await page.locator('[data-pricing]').getAttribute('data-state');
    await expect(page.locator('[data-plan="pro"] [data-price]')).toHaveText('₹2,999');
    if (state === 'build') expect(events).toContain('pricing_stale');
  });

  test('an unreachable API keeps the build state and never shows a made-up amount', async ({ page }) => {
    await page.route('**/api/v1/subscription/plans', (route) => route.abort());
    await page.goto('/pricing');
    const state = await page.locator('[data-pricing]').getAttribute('data-state');
    if (state === 'unavailable') {
      await expect(page.getByText('Prices are temporarily unavailable.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
      await expect(page.locator('[data-plan="pro"] [data-price]')).toHaveText('—');
    } else {
      await expect(page.locator('[data-plan="pro"] [data-price]')).not.toHaveText('—');
    }
  });
});
