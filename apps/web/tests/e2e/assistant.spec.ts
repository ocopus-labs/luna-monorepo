import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { assistantFixture, type AssistantFixture } from './assistant-fixtures';
import { owner, type Owner } from './catalog-fixtures';
import { businessOnPro } from './billing-fixtures';
import { expectNoA11yViolations, passConsent, settle, signIn } from './support';

/**
 * The assistant's page states on the shared parts (UI-4e): one `PageHeader`,
 * locked / restricted / switched-off states on `PageEmpty`, no live controls
 * behind a state that refuses the assistant, and no setting or env-var names
 * on screen. Runs against either API mode:
 *
 * - `AI_PROVIDER_FAKE=1`: the assistant answers from a script, so the
 *   workspace, a conversation, search and its filtered empty state are tested;
 * - no fake and no `AI_TENANT_ENABLE`: the server's kill switch is on for every
 *   business, so the switched-off page is tested instead.
 */

let f: AssistantFixture;
let plain: Owner;
let fakeAi = false;

test.beforeAll(async () => {
  test.setTimeout(400_000);
  const tag = `ai-e2e-${Date.now()}`;
  f = await assistantFixture(tag);
  // A Pro business that never turned the assistant on.
  plain = await owner(`${tag}-off`, 'QA Plain Cafe');
  await businessOnPro(plain.business.id);
  const status = await f.host.call<{ ready: boolean; code?: string }>(
    'GET',
    `/api/v1/business/${f.host.business.id}/agent/status`,
  );
  fakeAi = status.ready || status.code !== 'ASSISTANT_NOT_AVAILABLE';
});

const sessions = new Map<string, Awaited<ReturnType<BrowserContext['cookies']>>>();
async function as(page: Page, email: string, path: string) {
  const saved = sessions.get(email);
  if (saved) {
    await page.context().addCookies(saved);
  } else {
    await signIn(page, email);
    await passConsent(page);
    sessions.set(email, await page.context().cookies());
  }
  await page.goto(path);
  await settle(page);
  await page.waitForLoadState('networkidle').catch(() => {});
}

const NO_INTERNALS = /AI_TENANT|AI_PROVIDER|GROQ|_API_KEY|CEREBRAS|OPENROUTER|ASSISTANT_NOT_AVAILABLE/;

test('owner: one page heading; the assistant is usable, or the whole page says it is switched off', async ({
  page,
}) => {
  await as(page, f.host.email, `${f.host.business.base}/assistant`);
  await expect(page.getByRole('heading', { level: 1, name: 'Assistant' })).toHaveCount(1);
  if (fakeAi) {
    const ws = page.getByTestId('assistant-workspace');
    await expect(ws).toBeVisible();
    await expect(ws.getByRole('link', { name: 'New' })).toBeVisible();
    await expect(ws.getByRole('searchbox', { name: 'Search conversations' })).toBeVisible();
  } else {
    const blocked = page.getByTestId('assistant-blocked');
    await expect(blocked).toHaveAttribute('data-code', 'ASSISTANT_NOT_AVAILABLE');
    await expect(blocked.getByText("The assistant isn't open to businesses yet")).toBeVisible();
    // Nothing live behind a refused assistant (UI-0): no New, search or composer.
    await expect(page.getByRole('link', { name: 'New' })).toHaveCount(0);
    await expect(page.getByRole('searchbox')).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Message the assistant' })).toHaveCount(0);
  }
  await expect(page.locator('main')).not.toContainText(NO_INTERNALS);
  await expectNoA11yViolations(page);
});

test('owner: a conversation is listed; a search with no match offers Clear', async ({ page }) => {
  test.skip(!fakeAi, 'needs AI_PROVIDER_FAKE=1 on the API');
  await as(page, f.host.email, `${f.host.business.base}/assistant/new`);
  const consent = page.getByRole('button', { name: /agree|continue/i });
  if (await consent.isVisible().catch(() => false)) await consent.click();
  const box = page.getByRole('textbox', { name: 'Message the assistant' });
  await box.fill('What is running low?');
  await box.press('Enter');
  await page.waitForURL(/\/assistant\/[0-9a-f-]{20,}/, { timeout: 20_000 });
  const list = page.getByTestId('sessions-list');
  await expect(list.getByRole('link').first()).toBeVisible({ timeout: 20_000 });
  // Row actions sit in the shared 40 px menu.
  const menu = list.getByRole('button', { name: /^Actions for / }).first();
  await expect(menu).toBeVisible();
  expect((await menu.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(40);

  await page.getByRole('searchbox', { name: 'Search conversations' }).fill('zzzz-no-such-thing');
  await expect(page.getByText('No conversations match “zzzz-no-such-thing”')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(list.getByRole('link').first()).toBeVisible();
});

test('owner of a business without the assistant: locked, with the way to turn it on', async ({
  page,
}) => {
  await as(page, plain.email, `${plain.business.base}/assistant`);
  const refused = page.getByTestId('assistant-refused');
  await expect(refused).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Assistant' })).toBeVisible();
  await expect(refused.getByRole('link', { name: 'Turn on in Features' })).toHaveAttribute(
    'href',
    `${plain.business.base}/settings/features`,
  );
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(NO_INTERNALS);
});

test('assistant usage: figures on the shared summary, or the switched-off state instead of zeros', async ({
  page,
}) => {
  await as(page, f.host.email, `${f.host.business.base}/settings/assistant-usage`);
  if (fakeAi) {
    const usage = page.getByTestId('assistant-usage');
    await expect(usage).toBeVisible();
    await expect(usage.getByText(/^Questions answered,/)).toBeVisible();
    // Tokens are internal: never a figure on this page (UI-0).
    await expect(usage.getByText('Tokens', { exact: true })).toHaveCount(0);
  } else {
    await expect(page.getByText("The assistant isn't open to businesses yet")).toBeVisible();
    await expect(page.getByTestId('assistant-usage')).toHaveCount(0);
  }
  await expect(page.locator('main')).not.toContainText(NO_INTERNALS);
});
