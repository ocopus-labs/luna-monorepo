import { expect, test, type Page, type Request } from '@playwright/test';
import type { Owner } from './catalog-fixtures';
import { accept, createOrder, qrOrder, restaurantOwner, seedOrdersScenario, type OrdersScenario } from './orders-fixtures';
import { expectNoA11yViolations as axeCheck, orderName, passConsent, settle, signIn } from './support';
import type { Browser } from '@playwright/test';

/** One signed-in page per user for the whole file: Better Auth rate-limits sign-ins per IP. */
const sessions = new Map<string, Page>();
async function session(browser: Browser, email: string): Promise<Page> {
  let page = sessions.get(email);
  if (page) return page;
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  page = await context.newPage();
  // A refused sign-in must fail fast so the retry below can wait out the limit.
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(30_000);
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, email);
      break;
    } catch (error) {
      if (attempt >= 8) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);
  sessions.set(email, page);
  return page;
}
test.afterEach(async () => {
  for (const p of sessions.values()) {
    p.removeAllListeners('request');
    p.removeAllListeners('response');
  }
});
test.afterAll(async () => {
  for (const p of sessions.values()) await p.context().close();
  sessions.clear();
});

// PRD 04 §12 for the kitchen display and the hall board: only accepted
// orders reach the kitchen, one tap steps an item (one request), Complete
// waits with Undo, live arrival, the hall board carries no customer data,
// and axe.

test.describe.configure({ mode: 'serial' });

let host: Owner;
let s: OrdersScenario;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  host = await restaurantOwner('kds-e2e', 'QA Kitchen Display');
  s = await seedOrdersScenario(host);
  test.skip(!s.kdsOn, 'The KDS needs the Pro plan (set E2E_SUPER_ADMIN_EMAIL / _PASSWORD).');
  await session(browser, host.email);
});

async function kds(
  browser: Browser,
  path = '/kitchen-display/orders',
  before?: (page: Page) => unknown,
): Promise<Page> {
  const page = await session(browser, host.email);
  await before?.(page);
  await page.goto(`${host.business.base}${path}`);
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await settle(page);
  return page;
}


test('the KDS shows accepted orders only (Q53) and is accessible', async ({ browser }) => {
  const page = await kds(browser);
  const dineIn = page.getByRole('article', { name: orderName(s.dineIn) });
  await expect(dineIn).toBeVisible();
  // Ready-to-serve drinks skip the kitchen: only the food is on the ticket.
  await expect(dineIn.getByText('Paneer tikka')).toBeVisible();
  await expect(dineIn.getByText(/Masala chai|Lime soda/)).toHaveCount(0);
  if (s.waiting) {
    await expect(page.getByRole('article', { name: orderName(s.waiting) })).toHaveCount(0);
  }
  await expect(page.getByRole('button', { name: /Sound is blocked/ })).toBeVisible();
  await axeCheck(page);
});

test('a tap steps an item forward with one request (ORD-FR-51)', async ({ browser }) => {
  const writes: string[] = [];
  const page = await kds(browser, '/kitchen-display/orders', (p) =>
    p.on('request', (r: Request) => {
    if (r.method() === 'PATCH') writes.push(new URL(r.url()).pathname);
    }),
  );
  const ticket = page.getByRole('article', { name: orderName(s.takeaway) });
  const item = ticket.getByRole('button', { name: /^1\s*Paneer tikka\b.*Queued$/ });
  await item.click();
  await expect(ticket.getByRole('button', { name: /^1\s*Paneer tikka\b.*Preparing$/ })).toBeVisible();
  expect(writes.filter((p) => p.endsWith('/status'))).toHaveLength(1);
});

test('Complete waits three seconds with Undo; undo sends nothing', async ({ browser }) => {
  const writes: string[] = [];
  const page = await kds(browser, '/kitchen-display/orders', (p) =>
    p.on('request', (r: Request) => {
    if (r.method() === 'PATCH' && r.url().endsWith('/status') && !r.url().includes('/items/')) writes.push(r.url());
    }),
  );
  const ticket = page.getByRole('article', { name: orderName(s.ready) });
  await ticket.getByRole('button', { name: 'Complete' }).click();
  await ticket.getByRole('button', { name: /Completing · Undo/ }).click();
  await page.waitForTimeout(3500);
  expect(writes).toHaveLength(0);
  await expect(ticket.getByRole('button', { name: 'Complete' })).toBeVisible();
});

test('an accepted QR order reaches the kitchen live', async ({ browser }) => {
  test.skip(!s.waiting, 'QR ordering is rate-limited (20 an hour per IP); run again later.');
  const page = await kds(browser);
  // Food: a ready-to-serve drink would never reach the kitchen.
  const order = await qrOrder(host, 'T2', 'Ishaan Das', '9876500055', [
    { menuItemId: s.menu.paneer, name: 'Paneer tikka', quantity: 1, basePrice: 260 },
  ]);
  const article = page.getByRole('article', { name: orderName(order) });
  await page.waitForTimeout(2500);
  await expect(article).toHaveCount(0);
  await accept(host, order.id);
  await expect(article).toBeVisible({ timeout: 12_000 });
});

test('a drinks-only order never reaches the kitchen: it is ready as placed', async ({ browser }) => {
  const page = await kds(browser);
  const drinks = await createOrder(host, {
    orderType: 'takeaway',
    items: [{ menuItemId: s.menu.soda, name: 'Lime soda', quantity: 2, basePrice: 90 }],
  });
  expect(drinks.items.map((i) => i.status)).toEqual(['ready']);
  // A kitchen order placed after it arrives live, so the feed is current.
  const food = await createOrder(host, {
    orderType: 'takeaway',
    items: [{ menuItemId: s.menu.paneer, name: 'Paneer tikka', quantity: 1, basePrice: 260 }],
  });
  await expect(page.getByRole('article', { name: orderName(food) })).toBeVisible({ timeout: 12_000 });
  await expect(page.getByRole('article', { name: orderName(drinks) })).toHaveCount(0);
});

test('a new POS order arrives without a reload', async ({ browser }) => {
  const page = await kds(browser);
  const created = await createOrder(host, {
    orderType: 'takeaway',
    items: [{ menuItemId: s.menu.paneer, name: 'Paneer tikka', quantity: 1, basePrice: 260 }],
  });
  await expect(page.getByRole('article', { name: orderName(created) })).toBeVisible({
    timeout: 12_000,
  });
});

test('the hall board gets numbers only, no customer data (ORD-FR-63)', async ({ browser }) => {
  const bodies: string[] = [];
  const page = await kds(browser, '/kitchen-display/status', (p) =>
    p.on('response', async (r) => {
    if (r.url().includes('/display/') && r.url().endsWith('/queue')) bodies.push(await r.text());
    }),
  );
  await expect(page.getByRole('heading', { name: 'Ready' })).toBeVisible();
  expect(bodies.length).toBeGreaterThan(0);
  for (const b of bodies) {
    expect(b).not.toMatch(/Priya|Arjun|9876500/);
    expect(b).not.toMatch(/customerInfo|phone|items/);
  }
  await axeCheck(page);
});
