import { expect, test, type Browser, type Page } from '@playwright/test';
import { API_URL, BASE_URL, passConsent, signIn } from './support';
import { apiSession, member, type Call } from './catalog-fixtures';
import { routeFood, tableAt } from './store-fixtures';
import { qrSimpleStore, trackedOrderId, type QrSimpleSeed } from './qr-simple-fixtures';

/**
 * QA fix PR 3 (2026-10-20 audit): QR/online throttles and approvals, against
 * the real API. Every request here comes from one address (this machine),
 * exactly like guests on a restaurant's Wi-Fi.
 *
 *  - P0-2: two guests at one table both order; 30+ QR orders an hour from
 *    one address go through across tables; a flood from one address minting
 *    device ids still stops at the per-IP ceiling (last test: it spends the
 *    address's minute).
 *  - P2-11: the phone limit is a 429 `QR_PHONE_LIMIT`.
 *  - P1-7: STAFF voiding a line the kitchen has, or cancelling a cooking
 *    order, needs a manager's PIN approval online (API and the order page).
 *  - P2-10: once staff accept a table's order, the next round skips the queue.
 *  - P2-12: the ETA given on accept shows on the guest tracker (QR + online).
 */

test.describe.configure({ mode: 'serial' });

const PIN = '2580';
let seed: QrSimpleSeed;
let manager: { email: string; call: Call; memberId: string };
let staffRaw: Raw;
let tableNumbers: string[] = [];
let n = 0;
const uid = () => `${Date.now().toString(36)}${(n++).toString(36)}`.padEnd(20, 'x').slice(0, 32);
const phone = () => `98${String(Date.now() + n++).slice(-8)}`;
const biz = () => `/api/v1/business/${seed.host.business.id}`;

type Raw = <T = Record<string, unknown>>(
  method: string,
  path: string,
  body?: unknown,
) => Promise<{ status: number; body: T }>;

/** A signed-in session that returns the status instead of throwing. */
async function rawSession(email: string): Promise<Raw> {
  const res = await fetch(`${API_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({ email, password: 'qa-e2e-pass-2026' }),
  });
  if (!res.ok) throw new Error(`sign-in: ${res.status}`);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return async (method, path, body) => {
    const r = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        origin: BASE_URL,
        cookie,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as never };
  };
}

/** A guest's QR place, straight to the public route, as a phone would send it. */
async function place(
  tableNumber: string,
  opts: { device?: string; phone?: string; body?: Record<string, unknown> } = {},
): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`${API_URL}/api/v1/public/order/${seed.slug}/place`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: BASE_URL,
      'x-device-id': opts.device ?? uid(),
    },
    body: JSON.stringify(
      opts.body ?? {
        tableNumber,
        customerName: 'Guest',
        customerPhone: opts.phone ?? phone(),
        items: [{ menuItemId: seed.items.chai, name: 'Masala chai', quantity: 1, basePrice: 60 }],
        idempotencyKey: `qa3-${uid()}`,
      },
    ),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}

async function tracker(token: string): Promise<Record<string, any>> {
  const res = await fetch(`${API_URL}/api/v1/public/order/track/${token}`);
  return ((await res.json()) as { order: Record<string, any> }).order;
}

async function guest(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await routeFood(page);
  return page;
}

async function placeFromTable(page: Page, tableNumber: string, name: string, mobile: string): Promise<string> {
  await page.goto(`/order/${seed.slug}/${tableNumber}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Add Masala chai' }).first().click();
  await page.getByRole('button', { name: /View cart/ }).click();
  await page.getByRole('dialog', { name: 'Your order' }).getByRole('button', { name: /Continue/ }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Mobile number').fill(mobile);
  await page.getByRole('button', { name: /Send order to the restaurant/ }).click();
  await expect(page).toHaveURL(/\/order\/track\/[^/?]+\?placed=1/, { timeout: 20_000 });
  return decodeURIComponent(new URL(page.url()).pathname.split('/').pop() ?? '');
}

/** A dine-in POS order with its first line already in the kitchen (`preparing`). */
async function cookingOrder(): Promise<{ id: string; itemId: string; secondItemId: string }> {
  const r = await seed.host.call<{ order: { id: string; items: { id: string }[] } }>('POST', `${biz()}/orders`, {
    orderType: 'takeaway',
    items: [
      { menuItemId: seed.items.chai, name: 'Masala chai', quantity: 2, basePrice: 60 },
      { menuItemId: seed.items.cake, name: 'Chocolate fudge cake', quantity: 1, basePrice: 210 },
    ],
    idempotencyKey: `qa3-pos-${uid()}`,
  });
  const order = r.order;
  await seed.host.call('PATCH', `${biz()}/orders/${order.id}/items/${order.items[0]!.id}/status`, {
    status: 'preparing',
  });
  return { id: order.id, itemId: order.items[0]!.id, secondItemId: order.items[1]!.id };
}

async function approvalToken(
  action: 'void_after_kot' | 'cancel_order',
  orderId: string,
  itemId?: string,
): Promise<string> {
  // A void approval names its line (QA-3 follow-up: bound to the line).
  const ask = () =>
    staffRaw<{ approvalToken: string }>('POST', `${biz()}/manager-approvals`, {
      approverMemberId: manager.memberId,
      pin: PIN,
      action,
      orderId,
      ...(itemId && { itemId }),
    });
  let r = await ask();
  // The PIN route allows 2 a second; back-to-back approvals wait it out.
  if (r.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 1100));
    r = await ask();
  }
  expect(r.status).toBe(200);
  return r.body.approvalToken;
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  seed = await qrSimpleStore(`qa3-${Date.now()}`, 'Spice Route QA3');
  // Twenty more tables: a busy floor.
  tableNumbers = [];
  for (let i = 0; i < 20; i++) {
    const t = `Q${30 + i}`;
    await seed.host.call('POST', `${biz()}/tables`, {
      tableNumber: t,
      displayName: `Table ${t}`,
      capacity: 4,
      position: { x: i * 10, y: 0, section: 'Inside' },
    });
    tableNumbers.push(t);
  }
  const m = await member(seed.host, `qa3-mgr-${Date.now()}`, 'manager');
  const call = await apiSession(m.email);
  await call('PUT', `${biz()}/manager-pin`, { pin: PIN });
  const approvers = await seed.host.call<{ approvers?: { memberId: string; name: string | null }[] } | { memberId: string; name: string | null }[]>(
    'GET',
    `${biz()}/manager-pin/approvers`,
  );
  const list = Array.isArray(approvers) ? approvers : (approvers.approvers ?? []);
  const mine = list.find((a) => a.name === m.name) ?? list[0];
  if (!mine) throw new Error('no approver');
  manager = { email: m.email, call, memberId: mine.memberId };
  staffRaw = await rawSession(seed.staff.email);
});

test('P0-2: two guests on one Wi-Fi at one table both order from their phones', async ({ browser }) => {
  const a = await guest(browser);
  const b = await guest(browser);
  const table = tableAt(seed).tableNumber;
  const [ta, tb] = await Promise.all([
    placeFromTable(a, table, 'Asha', phone()),
    placeFromTable(b, table, 'Bilal', phone()),
  ]);
  expect(ta).not.toBe(tb);
  for (const t of [ta, tb]) expect((await tracker(t)).tableNumber).toBe(table);
  await a.context().close();
  await b.context().close();
});

test('P0-2: 30+ QR orders an hour from one address go through, across tables', async () => {
  const placed: string[] = [];
  for (let i = 0; i < 32; i++) {
    const r = await place(tableNumbers[i % tableNumbers.length]!);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    placed.push(r.body.trackingToken as string);
  }
  expect(new Set(placed).size).toBe(32);
});

test('P2-11: a phone over its limit gets 429 QR_PHONE_LIMIT', async () => {
  const mobile = phone();
  for (let i = 0; i < 3; i++) {
    // Tables the batch above left with one waiting order (cap 2 each).
    const r = await place(tableNumbers[12 + i]!, { phone: mobile });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  const refused = await place(tableNumbers[15]!, { phone: `+91 ${mobile.slice(0, 5)} ${mobile.slice(5)}` });
  expect(refused.status).toBe(429);
  expect(refused.body.code).toBe('QR_PHONE_LIMIT');
});

test('P2-10 + P2-12: after staff accept a table (with an ETA), the next round skips approval; the tracker shows Ready by', async ({
  browser,
}) => {
  const table = tableNumbers[19]!;
  const first = await place(table);
  expect(first.status).toBe(201);
  expect(first.body.order.status).toBe('pending_approval');
  const orderId = await trackedOrderId(API_URL, first.body.trackingToken);
  const accepted = await staffRaw('POST', `${biz()}/orders/${orderId}/accept`, { estimatedMinutes: 20 });
  expect(accepted.status).toBe(201);

  const t1 = await tracker(first.body.trackingToken);
  expect(t1.status).toBe('active');
  expect(t1.estimatedReadyAt).toBeTruthy();
  const eta = new Date(t1.estimatedReadyAt as string).getTime();
  expect(eta - Date.now()).toBeGreaterThan(18 * 60_000);
  expect(eta - Date.now()).toBeLessThan(21 * 60_000);

  // The guest's tracker says so, in words.
  const page = await guest(browser);
  await page.goto(`/order/track/${first.body.trackingToken}`);
  await expect(page.getByText(/Ready by/).first()).toBeVisible();
  await page.context().close();

  // "Add more" from the same table: straight to the kitchen.
  const second = await place(table);
  expect(second.status).toBe(201);
  expect(second.body.order.status).toBe('active');

  // Owners can turn it off: then every round waits again.
  const settings = await seed.host.call<{ settings: { version: number } }>('GET', `${biz()}/ordering/settings`);
  await seed.host.call('PUT', `${biz()}/ordering/settings`, {
    qrSkipApprovalAfterAccept: false,
    expectedVersion: settings.settings.version,
  });
  const third = await place(table);
  expect(third.status).toBe(201);
  expect(third.body.order.status).toBe('pending_approval');
  const s2 = await seed.host.call<{ settings: { version: number } }>('GET', `${biz()}/ordering/settings`);
  await seed.host.call('PUT', `${biz()}/ordering/settings`, {
    qrSkipApprovalAfterAccept: true,
    expectedVersion: s2.settings.version,
  });
});

test('P2-12: an online order accepted with an ETA shows Ready by on its tracker', async () => {
  const res = await fetch(`${API_URL}/api/v1/order-online/${seed.slug}/checkout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL, 'x-device-id': uid() },
    body: JSON.stringify({
      items: [{ menuItemId: seed.items.chai, name: 'Masala chai', quantity: 1, basePrice: 60 }],
      orderType: 'takeaway',
      customerName: 'Ravi',
      customerPhone: phone(),
      paymentMethod: 'cash',
      idempotencyKey: `qa3-on-${uid()}`,
    }),
  });
  const body = (await res.json()) as Record<string, any>;
  expect(res.status, JSON.stringify(body)).toBe(201);
  const token = (body.trackingToken ?? body.order?.trackingToken) as string;
  const orderId = await trackedOrderId(API_URL, token);
  const before = await tracker(token);
  expect(before.status).toBe('pending_approval');
  expect(before.estimatedReadyAt).toBeNull();
  // Online orders need a manager (BE-29); the manager gives 30 minutes.
  const mgr = await rawSession(manager.email);
  const r = await mgr('POST', `${biz()}/orders/${orderId}/accept`, { estimatedMinutes: 30 });
  expect(r.status).toBe(201);
  const after = await tracker(token);
  const eta = new Date(after.estimatedReadyAt as string).getTime();
  expect(eta - Date.now()).toBeGreaterThan(28 * 60_000);
  expect(eta - Date.now()).toBeLessThan(31 * 60_000);
});

test('P1-7: STAFF void of a line the kitchen has needs a manager; the manager approves with a PIN', async () => {
  const order = await cookingOrder();
  const refused = await staffRaw('PATCH', `${biz()}/orders/${order.id}/items/${order.itemId}/cancel`, {
    reason: 'customer_changed_mind',
  });
  expect(refused.status).toBe(403);
  expect(refused.body.code).toBe('MANAGER_APPROVAL_REQUIRED');
  expect((refused.body.details as { action: string }).action).toBe('void_after_kot');

  // A line the kitchen never heard of is just a correction.
  const free = await staffRaw('PATCH', `${biz()}/orders/${order.id}/items/${order.secondItemId}/cancel`, {
    reason: 'customer_changed_mind',
  });
  expect(free.status).toBe(200);

  // An approval to void another line of the same order can't void this one.
  const otherLine = await approvalToken('void_after_kot', order.id, order.secondItemId);
  const wrongLine = await staffRaw('PATCH', `${biz()}/orders/${order.id}/items/${order.itemId}/cancel`, {
    reason: 'customer_changed_mind',
    managerApprovalToken: otherLine,
  });
  expect(wrongLine.status).toBe(403);
  expect(wrongLine.body.code).toBe('MANAGER_APPROVAL_EXPIRED');

  const token = await approvalToken('void_after_kot', order.id, order.itemId);
  const ok = await staffRaw<{ order: { items: { id: string; status: string }[]; auditTrail?: unknown } }>(
    'PATCH',
    `${biz()}/orders/${order.id}/items/${order.itemId}/cancel`,
    { reason: 'customer_changed_mind', managerApprovalToken: token },
  );
  expect(ok.status).toBe(200);
  expect(ok.body.order.items.find((i) => i.id === order.itemId)?.status).toBe('cancelled');

  // The token works once.
  const again = await staffRaw('PATCH', `${biz()}/orders/${order.id}/items/${order.itemId}/cancel`, {
    reason: 'customer_changed_mind',
    managerApprovalToken: token,
  });
  expect(again.status).not.toBe(200);
});

test('P1-7: STAFF cancelling a cooking order needs a manager; a manager cancels on their own', async () => {
  const order = await cookingOrder();
  const refused = await staffRaw('PATCH', `${biz()}/orders/${order.id}/status`, {
    status: 'cancelled',
    reason: 'Guest left',
  });
  expect(refused.status).toBe(403);
  expect(refused.body.code).toBe('MANAGER_APPROVAL_REQUIRED');
  expect((refused.body.details as { action: string }).action).toBe('cancel_order');

  const token = await approvalToken('cancel_order', order.id);
  const ok = await staffRaw<{ order: { status: string } }>('PATCH', `${biz()}/orders/${order.id}/status`, {
    status: 'cancelled',
    reason: 'Guest left',
    managerApprovalToken: token,
  });
  expect(ok.status).toBe(200);
  expect(ok.body.order.status).toBe('cancelled');

  // A manager needs no approval.
  const other = await cookingOrder();
  const mgr = await rawSession(manager.email);
  const direct = await mgr('PATCH', `${biz()}/orders/${other.id}/status`, { status: 'cancelled', reason: 'Guest left' });
  expect(direct.status).toBe(200);
});

test('P1-7: on the order page a STAFF void asks for the manager’s PIN on the same screen', async ({ browser }) => {
  const order = await cookingOrder();
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  await signIn(page, seed.staff.email);
  await passConsent(page);
  await page.goto(`${seed.host.business.base}/orders/${order.id}`);
  await page.getByRole('button', { name: /Masala chai/ }).first().click();
  await page.getByRole('button', { name: 'Cancel item' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel item' }).click();

  const dialog = page.getByRole('dialog', { name: 'Manager approval' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/The kitchen already has it/)).toBeVisible();
  await dialog.getByRole('radio').first().click();
  await dialog.getByRole('textbox', { name: /^PIN/ }).fill(PIN);
  await dialog.getByRole('button', { name: 'Approve' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/Cancelled/).first()).toBeVisible();

  const r = await seed.host.call<{ order?: { items: { id: string; status: string }[] }; items?: { id: string; status: string }[] }>(
    'GET',
    `${biz()}/orders/${order.id}`,
  );
  const items = (r.order ?? r).items!;
  expect(items.find((i) => i.id === order.itemId)?.status).toBe('cancelled');
  await context.close();
});

// Last: it uses up this address's per-minute QR budget.
test('P0-2: a flood from one address minting device ids still stops at the per-IP ceiling', async () => {
  const statuses: number[] = [];
  const codes: string[] = [];
  for (let i = 0; i < 80; i++) {
    // A bad body: the throttle runs before validation, so nothing is written.
    const r = await place('nope', { body: { tableNumber: 'nope' } });
    statuses.push(r.status);
    if (r.status === 429) {
      codes.push(String(r.body.code));
      break;
    }
  }
  expect(statuses).toContain(429);
  expect(codes[0]).toBe('RATE_LIMITED');
  // Never at the old 5 a minute: well past it before the ceiling.
  expect(statuses.filter((s) => s !== 429).length).toBeGreaterThan(5);
});
