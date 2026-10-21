import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Request } from '@playwright/test';

/**
 * The PostHog beacon and the analytics question (PostHog plan PR 5). Needs a
 * build with analytics on, e.g.
 *   PUBLIC_POSTHOG_KEY=phc_e2e PUBLIC_POSTHOG_HOST=https://ph.example.test pnpm build
 * (skipped otherwise). Nothing reaches the network: the capture host is
 * answered here.
 */

async function capture(page: Page) {
  const sent: { event: string; distinct_id: string; properties: Record<string, unknown> }[] = [];
  await page.route('https://ph.example.test/**', async (route) => {
    sent.push(JSON.parse(route.request().postData() ?? '{}'));
    await route.fulfill({ status: 200, body: '{}' });
  });
  return sent;
}

async function analyticsOn(page: Page) {
  await page.goto('/');
  return (await page.locator('html').getAttribute('data-ph-key')) !== null;
}

test.describe('analytics (PostHog beacon + question)', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(!(await analyticsOn(page)), 'build without PUBLIC_POSTHOG_KEY');
    await page.evaluate(() => localStorage.clear());
  });

  test('a cookieless page view with the path only, nothing stored', async ({ page }) => {
    const sent = await capture(page);
    await page.goto('/pricing?utm_source=news&email=a%40b.in#x');
    await expect.poll(() => sent.length).toBeGreaterThan(0);
    const view = sent.find((e) => e.event === '$pageview')!;
    expect(view.distinct_id).toBe('$posthog_cookieless');
    expect(view.properties).toMatchObject({
      $cookieless_mode: true,
      $process_person_profile: false,
      $pathname: '/pricing',
      utm_source: 'news',
    });
    expect(JSON.stringify(view)).not.toContain('a@b.in');
    expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
    expect(await page.context().cookies()).toEqual([]);
  });

  test('the question waits for a scroll, moves nothing, is accessible, and is kept', async ({ page }) => {
    await capture(page);
    const choiceScript: Request[] = [];
    page.on('request', (r) => r.url().endsWith('/choice.js') && choiceScript.push(r));
    await page.goto('/');
    const strip = page.locator('#analytics-prompt');
    await expect(strip).toBeHidden();
    expect(choiceScript).toEqual([]);

    await page.evaluate(() => {
      (window as unknown as { __cls: number }).__cls = 0;
      new PerformanceObserver((l) => {
        for (const e of l.getEntries() as unknown as { value: number }[]) (window as unknown as { __cls: number }).__cls += e.value;
      }).observe({ type: 'layout-shift', buffered: false });
    });
    await page.mouse.wheel(0, 400);
    await expect(strip).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __cls: number }).__cls)).toBe(0);
    const v = await new AxeBuilder({ page }).include('#analytics-prompt').withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
    expect(v.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical')).toEqual([]);

    await strip.getByRole('button', { name: 'Allow' }).click();
    await expect(strip).toBeHidden();
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('luna:analytics') ?? 'null'));
    expect(kept).toMatchObject({ granted: true, v: expect.any(String), id: expect.any(String) });

    // Next page: the kept id, no question.
    const sent = await capture(page);
    await page.goto('/features');
    await page.mouse.wheel(0, 400);
    await expect.poll(() => sent.length).toBeGreaterThan(0);
    expect(sent[0]!.distinct_id).toBe(kept.id);
    expect(sent[0]!.properties.$cookieless_mode).toBe(false);
    await expect(page.locator('#analytics-prompt')).toBeHidden();
  });

  test('No thanks stays cookieless, and the footer link asks again', async ({ page }) => {
    await capture(page);
    await page.goto('/');
    await page.mouse.wheel(0, 400);
    await page.locator('#analytics-prompt').getByRole('button', { name: 'No thanks' }).click();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('luna:analytics') ?? 'null'))).toMatchObject({ granted: false });
    await page.goto('/privacy#choice');
    await page.mouse.wheel(0, 200);
    await expect(page.locator('#analytics-prompt')).toBeVisible();
  });
});
