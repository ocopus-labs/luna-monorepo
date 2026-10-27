import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// One of each template (brief §3.1), plus the fixed pages.
const ROUTES = [
  '/', '/pricing', '/contact', '/privacy', '/terms', '/dpa', '/security', '/subprocessors', '/credits', '/404',
  '/features', '/features/pos-billing', '/features/qr-table-ordering', '/for', '/for/cafes',
  '/compare', '/compare/petpooja', '/guides', '/guides/gst-on-restaurant-bills', '/glossary', '/faq',
];

async function axe(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
}

// The plans v2 ladder, with a changed Pro price so the stale path runs.
const plan = (slug: string, name: string, monthly: string, yearly: string | null, sortOrder: number, o: Record<string, unknown> = {}) => ({
  slug,
  displayName: name,
  tier: slug.toUpperCase(),
  priceMonthly: monthly,
  priceYearly: null,
  listPriceYearly: yearly,
  contactSales: false,
  currency: 'INR',
  maxTeamMembers: null,
  maxOrdersPerMonth: null,
  sortOrder,
  ...o,
});
const PLANS = {
  plans: [
    plan('free', 'Free', '0.00', null, 0, { maxTeamMembers: 2, maxOrdersPerMonth: 300 }),
    plan('starter', 'Starter', '299.00', '2990.00', 1),
    plan('growth', 'Growth', '699.00', '6990.00', 2),
    plan('pro', 'Pro', '1299.00', '12990.00', 3),
    plan('enterprise', 'Enterprise', '0.00', null, 4, { contactSales: true }),
  ],
  pricesTaxExclusive: true,
  gstRatePercent: 18,
  trial: { days: 14, planSlug: 'pro' },
};

test.describe('accessibility (axe, WCAG 2.2 AA)', () => {
  for (const route of ROUTES) {
    test(`${route} has no serious or critical violations`, async ({ page }) => {
      await page.goto(route);
      // Reveal every section so axe sees the final colours, not a fade.
      await page.evaluate(() => document.querySelectorAll('.reveal').forEach((el) => el.classList.add('is-in')));
      // Let the 180 ms fade and the hero fragments' entrance finish first.
      await page.waitForTimeout(1200);
      const v = await axe(page);
      expect(v.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    });
  }

  test('the FAQ opens with the keyboard', async ({ page }) => {
    await page.goto('/#faq');
    const first = page.locator('#faq summary').first();
    await first.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#faq details').first()).toHaveAttribute('open', '');
  });
});

test.describe('the trial CTA', () => {
  test('goes to the app register page with the plan and a placement', async ({ page }) => {
    await page.goto('/');
    const hero = page.locator('a[data-cta="hero"]');
    await expect(hero).toHaveText(/Start free trial/);
    await expect(hero).toHaveAttribute('href', /\/register\?plan=pro&src=hero$/);
  });

  test('carries allowlisted UTM keys and drops everything else', async ({ page }) => {
    await page.goto('/?utm_source=google&utm_campaign=Diwali_2026&email=a@b.in&utm_medium=%3Cx%3E');
    const href = (await page.locator('a[data-cta="hero"]').getAttribute('href')) ?? '';
    const q = new URL(href).searchParams;
    expect(q.get('utm_source')).toBe('google');
    expect(q.get('utm_campaign')).toBe('diwali_2026');
    expect(q.has('utm_medium')).toBe(false);
    expect(q.has('email')).toBe(false);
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
  test('every home section is visible (nothing waits for a fade-in)', async ({ page }) => {
    await page.goto('/');
    for (const id of ['pos-title', 'kitchen-title', 'tables-title', 'reports-title', 'caps-title', 'price-title', 'faq-title']) {
      await expect(page.locator(`#${id}`)).toBeVisible();
    }
  });
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('sections are shown at rest, with no transform', async ({ page }) => {
    await page.goto('/');
    const s = page.locator('section.reveal').first();
    await expect(s).toHaveCSS('opacity', '1');
    await expect(s).toHaveCSS('transform', 'none');
  });
});

test.describe('pricing revalidation', () => {
  test('a changed price is replaced in place and logged as stale', async ({ page }) => {
    const events: string[] = [];
    await page.exposeFunction('__ev', (n: string) => events.push(n));
    await page.addInitScript(() =>
      document.addEventListener('mkt:track', (e) =>
        (window as unknown as { __ev: (n: string) => void }).__ev((e as CustomEvent).detail.name),
      ),
    );
    await page.route('**/api/v1/subscription/plans', (route) => route.fulfill({ json: PLANS }));
    await page.goto('/pricing');
    const state = await page.locator('[data-pricing]').getAttribute('data-state');
    await expect(page.locator('[data-plan="pro"] [data-price="yearly"]')).toHaveText('₹1,082');
    await expect(page.locator('[data-plan="pro"] [data-limit="maxOrdersPerMonth"]')).toHaveText('Unlimited');
    if (state === 'build') await expect.poll(() => events).toContain('pricing_stale');
  });

  test('the home pricing block revalidates when scrolled near', async ({ page }) => {
    await page.route('**/api/v1/subscription/plans', (route) => route.fulfill({ json: PLANS }));
    await page.goto('/');
    await page.locator('#pricing').scrollIntoViewIfNeeded();
    await expect(page.locator('#pricing [data-plan="pro"] [data-price="yearly"]')).toHaveText('₹1,082');
  });

  test('an unreachable API keeps the build state and never shows a made-up amount', async ({ page }) => {
    await page.route('**/api/v1/subscription/plans', (route) => route.abort());
    await page.goto('/pricing');
    const state = await page.locator('[data-pricing]').getAttribute('data-state');
    if (state === 'unavailable') {
      await expect(page.getByText('Prices are temporarily unavailable.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
      await expect(page.locator('[data-plan="pro"] [data-price="yearly"]')).toHaveText('—');
    } else {
      await expect(page.locator('[data-plan="pro"] [data-price="yearly"]')).not.toHaveText('—');
    }
  });

  test('Retry fills the prices in once the API answers', async ({ page }) => {
    let up = false;
    await page.route('**/api/v1/subscription/plans', (route) => (up ? route.fulfill({ json: PLANS }) : route.abort()));
    await page.goto('/pricing');
    test.skip((await page.locator('[data-pricing]').getAttribute('data-state')) !== 'unavailable', 'this build has prices');
    up = true;
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.locator('[data-plan="pro"] [data-price="yearly"]')).toHaveText('₹1,082');
    await expect(page.getByText('Prices are temporarily unavailable.')).toBeHidden();
  });
});

test.describe('plans v2 ladder', () => {
  test('five plans: four columns, Enterprise shows its "from" anchor, yearly by default with a monthly toggle', async ({ page }) => {
    await page.goto('/pricing');
    test.skip((await page.locator('[data-pricing]').getAttribute('data-state')) !== 'build', 'this build has no prices');
    const root = page.locator('[data-pricing="page"]');
    await expect(root.locator('.plans > .plan')).toHaveCount(4);
    const ent = root.locator('.plan-row[data-plan="enterprise"]');
    await expect(ent).toContainText('From ₹2,499');
    await expect(ent).toContainText('Yearly ₹24,990 per outlet (10 × monthly).');
    await expect(ent).toContainText('Custom pricing from 5 outlets.');
    await expect(ent.getByRole('link', { name: /Talk to us/ })).toHaveAttribute('href', /^mailto:/);
    await expect(root.locator('[data-plan="enterprise"]')).not.toContainText('Free');
    // Each column's line is its tier theme (src/lib/pricing.ts THEMES).
    await expect(root.locator('[data-plan="starter"] p.muted').first()).toHaveText('Take orders from every table and online.');
    await expect(root.locator('[data-plan="growth"] p.muted').first()).toHaveText('Run the kitchen, the stock and the regulars.');
    await expect(root.locator('[data-plan="starter"] [data-price="yearly"]')).toBeVisible();
    await expect(root.locator('[data-plan="starter"] [data-price="monthly"]')).toBeHidden();
    await root.getByRole('radio', { name: 'Monthly' }).check();
    await expect(root.locator('[data-plan="starter"] [data-price="monthly"]')).toBeVisible();
    await expect(root).not.toContainText('Monthly billing');
  });
});

test.describe('SEO', () => {
  test('canonicals are clean URLs that match the sitemap', async ({ page, request }) => {
    const sitemap = await (await request.get('/sitemap-0.xml')).text();
    for (const [route, path] of [['/', '/'], ['/pricing', '/pricing'], ['/contact', '/contact']] as const) {
      await page.goto(route);
      const href = await page.locator('link[rel="canonical"]').getAttribute('href');
      expect(new URL(href ?? '').pathname).toBe(path);
      expect(sitemap).toContain(`<loc>${href}</loc>`);
    }
  });
  test('the 404 page is noindex and left out of the sitemap', async ({ page, request }) => {
    await page.goto('/404');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    expect(await (await request.get('/sitemap-0.xml')).text()).not.toContain('404');
  });
});

test.describe('reflow at 320 px (1.4.10)', () => {
  test.use({ viewport: { width: 320, height: 720 } });
  for (const route of ROUTES) {
    test(`${route} has no horizontal scroll`, async ({ page }) => {
      await page.goto(route);
      const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      expect(sw).toBeLessThanOrEqual(cw);
    });
  }
  test('sign in is reachable from the menu', async ({ page }) => {
    await page.goto('/');
    await page.getByText('Menu', { exact: true }).click();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  });
});

test('Retry keeps focus and announces the outcome', async ({ page }) => {
  await page.route('**/api/v1/subscription/plans', (route) => route.abort());
  await page.goto('/pricing');
  test.skip((await page.locator('[data-pricing]').getAttribute('data-state')) !== 'unavailable', 'this build has prices');
  const retry = page.getByRole('button', { name: 'Retry' });
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-retry-msg]')).toHaveText('Prices are still unavailable. Try again in a minute.');
  await expect(retry).toBeFocused();
});

test.describe('content templates', () => {
  test('a guide answers first, is dated and cites its sources', async ({ page }) => {
    await page.goto('/guides/gst-on-restaurant-bills');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('GST on restaurant bills');
    await expect(page.locator('header .lede')).toContainText('5%');
    await expect(page.locator('.byline').first()).toContainText(/Updated .* 2026/);
    await expect(page.getByRole('heading', { name: 'Sources' })).toBeVisible();
    await expect(page.locator('.sources a').first()).toHaveAttribute('href', /cbic-gst\.gov\.in/);
  });

  test('breadcrumbs mark the current page and link back up', async ({ page }) => {
    await page.goto('/features/pos-billing');
    const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
    await expect(crumbs.getByRole('link', { name: 'Features' })).toHaveAttribute('href', '/features');
    await expect(crumbs.locator('[aria-current="page"]')).toHaveText('POS and billing');
  });

  test('"On this page" links reach their sections with the keyboard', async ({ page }) => {
    await page.goto('/guides/what-is-a-kot');
    const toc = page.getByRole('navigation', { name: 'On this page' });
    const first = toc.getByRole('link').first();
    await first.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#/);
  });

  test('comparison pages say "as of" under competitor facts', async ({ page }) => {
    await page.goto('/compare/petpooja');
    await expect(page.locator('.asof').first()).toContainText(/as of 11 October 2026/i);
    await expect(page.getByRole('heading', { name: /Where Petpooja is ahead/ })).toBeVisible();
  });

  test('the glossary jumps to a term by anchor', async ({ page }) => {
    await page.goto('/glossary#kot');
    await expect(page.locator('#kot dt')).toContainText('KOT');
  });

  test('llms.txt, robots.txt and the guides feed are served', async ({ request }) => {
    const llms = await (await request.get('/llms.txt')).text();
    expect(llms.startsWith('# ')).toBe(true);
    expect(llms).toContain('/features/pos-billing');
    const robots = await (await request.get('/robots.txt')).text();
    expect(robots).toContain('User-agent: OAI-SearchBot');
    const rss = await (await request.get('/guides/rss.xml')).text();
    expect(rss).toContain('<rss version="2.0"');
  });

  test('the 404 page links to the main hubs', async ({ page }) => {
    await page.goto('/404');
    for (const name of ['Features', 'Pricing', 'Guides', 'Glossary']) await expect(page.getByRole('link', { name, exact: true }).first()).toBeVisible();
  });
});
