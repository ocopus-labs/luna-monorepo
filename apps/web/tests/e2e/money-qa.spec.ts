import { expect, test } from '@playwright/test';
import { passConsent, signIn } from './support';
import { apiSession, member, setFeature, type Call, type Owner } from './catalog-fixtures';
import { addCustomer, mobile } from './customers-fixtures';
import { enableFeature, enableLoyalty } from './loyalty-fixtures';
import { enableQrOrdering, qrOrder, restaurantOwner, upgradeToPro } from './orders-fixtures';
import { registerForGst } from './gst-fixtures';

/**
 * QA fix PR 2 (2026-10-20 role-play audit, tmp-inv/qa-audit/REPORT.md): the
 * money path. Every scenario runs through the real API on pos_test; two drive
 * the UI (the till's "drawer is closed" prompt, the refund dialog's cash
 * warning).
 *
 *   P0-3 cash with no drawer open: refused, or a manager's late cash
 *   P0-4 service charge on every dine-in order (POS and QR table), never takeaway
 *   P0-5 tips stored apart: in payment reports, receipt and export, not in sales or GST
 *   P2-3 won't fix: CGST and SGST are each rounded on their own (statutory), checked here
 *   P1-9 HSN summary by HSN/SAC, SAC 996331 by default
 *   P2-7 closing someone else's drawer needs a manager; the variance is the opener's
 *   P2-8 loyalty earned on settlement (no Complete needed), once
 *   P2-13 a card payment refunded in cash needs a reason and warns
 */

const key = () => `money-${crypto.randomUUID()}`;

interface Seed {
  host: Owner;
  manager: Call;
  staff: Call;
  staff2: Call;
  staffEmail: string;
  items: { paneer: string; thali: string; cola: string };
  tables: Record<string, string>;
}
let seed: Seed;
const biz = () => `/api/v1/business/${seed.host.business.id}`;
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

type ApiOrder = {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  balanceDue: string | number;
  pricing: {
    subtotal: number;
    serviceCharge: number;
    serviceChargeRate?: number;
    taxAmount: number;
    total: number;
    taxBreakdown?: {
      componentTotals: Record<string, number>;
      items: { components: { name: string; amount: number }[]; totalTax: number }[];
    };
  };
};

/** Raw call: the status and the parsed body, never throwing. */
async function raw(call: Call, method: string, path: string, body?: unknown) {
  return call(method, path, body).then(
    (b: unknown) => ({ status: 200, body: b as Record<string, any> }),
    (e: Error) => {
      const m = /:\s*(\d{3})\s+(.*)$/s.exec(e.message);
      let parsed: Record<string, any> = {};
      try {
        parsed = JSON.parse(m?.[2] ?? '{}');
      } catch {
        /* text */
      }
      return { status: Number(m?.[1] ?? 0), body: parsed };
    },
  );
}

const line = (menuItemId: string, name: string, basePrice: number, quantity = 1) => ({
  menuItemId,
  name,
  quantity,
  basePrice,
});

async function order(
  orderType: 'dine_in' | 'takeaway',
  lines: ReturnType<typeof line>[],
  extra: Record<string, unknown> = {},
  call: Call = seed.host.call,
): Promise<ApiOrder> {
  const r = await call<{ order: ApiOrder }>('POST', `${biz()}/orders`, {
    orderType,
    items: lines,
    idempotencyKey: key(),
    ...extra,
  });
  return orderOf(r.order.id);
}
async function orderOf(id: string): Promise<ApiOrder> {
  const r = await seed.host.call<{ order?: ApiOrder } & ApiOrder>('GET', `${biz()}/orders/${id}`);
  return r.order ?? r;
}
async function drawer(call: Call = seed.host.call) {
  return call<{
    session: {
      id: string;
      totals: Record<string, number> | null;
      expectedAmount: number | null;
    } | null;
  }>('GET', `${biz()}/cash-drawer/current`);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  const host = await restaurantOwner('money', 'Money Path Kitchen');
  await upgradeToPro(host);
  await setFeature(host, 'tables', true);
  await enableQrOrdering(host);
  await enableLoyalty(host);
  await enableFeature(host, 'full-analytics').catch(() => undefined);
  // GST registered, 10 % service charge (gst-fixtures).
  await registerForGst(host, 10);
  const post = async (path: string, body: unknown) => {
    const r = await host.call<Record<string, { id: string } | string>>(
      'POST',
      `${biz2(host)}/menu${path}`,
      body,
    );
    const v = (r.item ?? r.category ?? r.id) as { id: string } | string;
    return typeof v === 'string' ? v : v.id;
  };
  const mains = await post('/categories', { name: 'Mains', requiresKitchen: false });
  const drinks = await post('/categories', { name: 'Drinks', requiresKitchen: false });
  const items = {
    // No HSN of its own: a restaurant files it under SAC 996331 (P1-9).
    paneer: await post('/items', {
      name: 'Paneer Tikka',
      price: 295,
      categoryId: mains,
      customTaxRate: 5,
    }),
    thali: await post('/items', {
      name: 'Veg thali',
      price: 280,
      categoryId: mains,
      taxCode: '996331',
      customTaxRate: 5,
    }),
    cola: await post('/items', {
      name: 'Cola (bottled)',
      price: 60,
      categoryId: drinks,
      taxCode: '2202',
      customTaxRate: 18,
    }),
  };
  const tables: Record<string, string> = {};
  for (const n of ['M1', 'M2', 'M3']) {
    const r = await host.call<{ table?: { id: string }; id?: string }>(
      'POST',
      `${biz2(host)}/tables`,
      {
        tableNumber: n,
        displayName: `Table ${n}`,
        capacity: 4,
        position: { x: 0, y: 0, section: 'Inside' },
      },
    );
    tables[n] = r.table?.id ?? (r.id as string);
  }
  const mgr = await member(host, 'money-mgr', 'manager');
  const st = await member(host, 'money-staff', 'staff');
  const st2 = await member(host, 'money-staff2', 'staff');
  seed = {
    host,
    manager: await apiSession(mgr.email),
    staff: await apiSession(st.email),
    staff2: await apiSession(st2.email),
    staffEmail: st.email,
    items,
    tables,
  };
});
const biz2 = (host: Owner) => `/api/v1/business/${host.business.id}`;

test('P2-3 (will not fix): CGST and SGST are each 2.5 % of ₹295, rounded per head: 7.38 + 7.38', async () => {
  const o = await order('takeaway', [line(seed.items.paneer, 'Paneer Tikka', 295)]);
  expect(o.pricing.serviceCharge).toBe(0);
  expect(o.pricing.taxAmount).toBe(14.76);
  expect(o.pricing.total).toBe(309.76);
  const split = o.pricing.taxBreakdown!.componentTotals;
  expect(split).toEqual({ CGST: 7.38, SGST: 7.38 });
  for (const item of o.pricing.taxBreakdown!.items) {
    const [cg, sg] = item.components;
    expect(cg!.amount).toBe(sg!.amount);
    expect(Math.round(item.totalTax * 100)).toBe(Math.round(cg!.amount * 100) * 2);
  }
});

test('P0-4: a QR table order takes the same service charge as a POS dine-in order; takeaway takes none', async () => {
  const lines = [
    line(seed.items.thali, 'Veg thali', 280, 2),
    line(seed.items.cola, 'Cola (bottled)', 60),
  ];
  const pos = await order('dine_in', lines, { tableId: seed.tables.M1 });
  // 560 + 60 = 620; 10 % = 62.
  expect(pos.pricing.serviceCharge).toBe(62);
  expect(pos.pricing.serviceChargeRate).toBe(10);
  const placed = await qrOrder(seed.host, 'M2', 'Neha Gupta', mobile('4411'), lines);
  const qr = await orderOf(placed.id);
  expect(qr.pricing.serviceCharge).toBe(pos.pricing.serviceCharge);
  expect(qr.pricing.taxAmount).toBe(pos.pricing.taxAmount);
  expect(qr.pricing.total).toBe(pos.pricing.total);
  const away = await order('takeaway', lines);
  expect(away.pricing.serviceCharge).toBe(0);
  expect(away.pricing.total).toBeLessThan(pos.pricing.total);
});

test('P0-3: cash with no drawer open is refused; a manager may record it late; with the drawer open it lands', async () => {
  // The business keeps drawers: one was opened and closed today.
  await seed.host.call('POST', `${biz()}/cash-drawer/open`, { openingAmount: 500 });
  await seed.host.call('POST', `${biz()}/cash-drawer/close`, { actualAmount: 500 });

  const o = await order('takeaway', [line(seed.items.thali, 'Veg thali', 280)], {}, seed.staff);
  const total = Number(o.balanceDue);
  const cash = (lateCash?: boolean) => ({
    orderId: o.id,
    amount: total,
    method: 'cash',
    cashReceived: total,
    idempotencyKey: key(),
    ...(lateCash && { lateCash }),
  });

  const staff = await raw(seed.staff, 'POST', `${biz()}/payments`, cash());
  expect(staff.status).toBe(409);
  expect(staff.body.code).toBe('CASH_DRAWER_CLOSED');
  expect(staff.body.details).toMatchObject({ canRecordLate: false });
  expect(Number((await orderOf(o.id)).balanceDue)).toBe(total);
  const staffLate = await raw(seed.staff, 'POST', `${biz()}/payments`, cash(true));
  expect(staffLate.status).toBe(403);
  expect(staffLate.body.code).toBe('LATE_CASH_REQUIRES_MANAGER');

  const mgr = await raw(seed.manager, 'POST', `${biz()}/payments`, cash());
  expect(mgr.body.details).toMatchObject({ canRecordLate: true });
  const late = await seed.manager<{ lateCash?: { sessionId: string }; drawerRecorded?: boolean }>(
    'POST',
    `${biz()}/payments`,
    cash(true),
  );
  expect(late.drawerRecorded).toBe(true);
  expect(late.lateCash?.sessionId).toBeTruthy();
  const session = await seed.host.call<{
    session: { expectedAmount: number; difference: number; totals: { lateCashTotal: number } };
  }>('GET', `${biz()}/cash-drawer/${late.lateCash!.sessionId}`);
  // Counted 500 at close; the late cash is now expected, so the count is short by it.
  expect(session.session.expectedAmount).toBe(500 + total);
  expect(session.session.difference).toBe(-total);
  expect(session.session.totals.lateCashTotal).toBe(total);

  // With the drawer open, STAFF cash lands in it and in expected cash.
  await seed.staff('POST', `${biz()}/cash-drawer/open`, { openingAmount: 1000 });
  const o2 = await order('takeaway', [line(seed.items.cola, 'Cola (bottled)', 60)], {}, seed.staff);
  const t2 = Number(o2.balanceDue);
  const ok = await seed.staff<{ drawerRecorded?: boolean }>('POST', `${biz()}/payments`, {
    orderId: o2.id,
    amount: t2,
    method: 'cash',
    cashReceived: t2,
    idempotencyKey: key(),
  });
  expect(ok.drawerRecorded).toBe(true);
  const current = await drawer();
  expect(current.session?.expectedAmount).toBe(1000 + t2);
});

test("P2-7: STAFF cannot close a drawer someone else opened; a manager can and the variance stays the opener's", async () => {
  // `staff` opened the drawer in the previous test.
  const other = await raw(seed.staff2, 'POST', `${biz()}/cash-drawer/close`, {
    actualAmount: 1000,
  });
  expect(other.status).toBe(403);
  expect(other.body.code).toBe('DRAWER_CLOSE_NOT_OPENER');
  const before = await drawer();
  const expected = before.session!.expectedAmount!;
  const closed = await seed.manager<{
    session: {
      difference: number;
      openedBy: { id: string };
      closedBy: { id: string };
      varianceOwner: { id: string };
    };
  }>('POST', `${biz()}/cash-drawer/close`, {
    actualAmount: expected - 20,
    notes: 'Short 20, checked twice',
  });
  expect(closed.session.difference).toBe(-20);
  expect(closed.session.varianceOwner.id).toBe(closed.session.openedBy.id);
  expect(closed.session.closedBy.id).not.toBe(closed.session.openedBy.id);
});

test('P0-5: a card tip is stored apart: in the summary, receipt and export; not in sales, the bill or GST', async () => {
  await seed.host.call('POST', `${biz()}/cash-drawer/open`, { openingAmount: 0 });
  const o = await order('takeaway', [line(seed.items.thali, 'Veg thali', 280)]);
  const total = Number(o.balanceDue);
  const before = await seed.host.call<{
    summary: {
      grossAmount: number;
      tipsAmount: number;
      byMethod: Record<string, { gross: number; tips: number }>;
    };
  }>('GET', `${biz()}/payments/summary?from=${today()}&to=${today()}`);
  const paid = await seed.host.call<{ payment: { id: string; amount: string; tipAmount: string } }>(
    'POST',
    `${biz()}/payments`,
    {
      orderId: o.id,
      amount: total,
      method: 'card',
      tipAmount: 40,
      transactionReference: 'AUTH-4021',
      idempotencyKey: key(),
    },
  );
  expect(Number(paid.payment.amount)).toBe(total);
  expect(Number(paid.payment.tipAmount)).toBe(40);
  const after = await orderOf(o.id);
  expect(after.paymentStatus).toBe('paid');
  expect(after.pricing.total).toBe(total);

  const s = await seed.host.call<{
    summary: {
      grossAmount: number;
      tipsAmount: number;
      byMethod: Record<string, { gross: number; tips: number }>;
    };
  }>('GET', `${biz()}/payments/summary?from=${today()}&to=${today()}`);
  expect(s.summary.tipsAmount - before.summary.tipsAmount).toBe(40);
  expect(s.summary.byMethod.card!.tips - (before.summary.byMethod.card?.tips ?? 0)).toBe(40);
  // Gross counts the bill only.
  expect(Math.round((s.summary.grossAmount - before.summary.grossAmount) * 100)).toBe(
    Math.round(total * 100),
  );

  const receipt = await seed.host.call<{
    receipt?: { totals: { tips: number; paid: number } };
    totals?: { tips: number; paid: number };
  }>('GET', `${biz()}/orders/${o.id}/receipt`);
  const totals = (receipt.receipt ?? receipt).totals!;
  expect(totals.tips).toBe(40);
  expect(totals.paid).toBe(total);

  const res = await fetch(
    `${process.env.E2E_API_URL ?? 'http://localhost:3000'}${biz()}/payments/export?from=${today()}&to=${today()}&method=card`,
    { headers: await cookieHeaders(seed.host.email) },
  );
  const csv = await res.text();
  const [head, ...rows] = csv.trim().split(/\r?\n/);
  expect(head).toContain('Tip');
  const cols = head!.split(',');
  const tipCol = cols.indexOf('Tip');
  const amountCol = cols.indexOf('Amount');
  const row = rows.find((r) => r.split(',')[tipCol] === '40.00');
  expect(row, csv).toBeTruthy();
  expect(row!.split(',')[amountCol]).toBe(total.toFixed(2));
});

test('P1-9: the HSN summary groups by HSN/SAC; a dish with none is SAC 996331, described as the service', async () => {
  const gst = await seed.host.call<{
    summary: {
      hsnSummary: {
        hsnCode: string;
        description: string;
        quantity: number;
        totalTax: number;
        cgst: number;
        sgst: number;
      }[];
    };
  }>('GET', `${biz()}/tax/gst-summary?from=${today()}&to=${today()}`);
  const codes = gst.summary.hsnSummary.map((h) => h.hsnCode);
  expect(codes).toContain('996331');
  expect(codes).toContain('2202');
  expect(codes).not.toContain('NA');
  const sac = gst.summary.hsnSummary.find((h) => h.hsnCode === '996331' && h.quantity > 0)!;
  expect(sac.description).toBe('Restaurant, cafe and takeaway food services');
  expect(sac.description).not.toBe('Paneer Tikka');
  for (const h of gst.summary.hsnSummary) {
    expect(Math.round((h.cgst + h.sgst) * 100)).toBe(Math.round(h.totalTax * 100));
  }
});

test('P2-8: a cafe that never taps Complete still earns: points on the settling payment, once', async () => {
  const c = await addCustomer(seed.host, { name: 'Ravi Kumar', phone: mobile('7788') });
  const o = await order('takeaway', [line(seed.items.thali, 'Veg thali', 280, 2)], {
    customerId: c.id,
  });
  const total = Number(o.balanceDue);
  const points = async () =>
    (
      await seed.host.call<{ summary: { balance: number } }>(
        'GET',
        `${biz()}/loyalty/customers/${c.id}`,
      )
    ).summary.balance;
  await seed.host.call('POST', `${biz()}/payments`, {
    orderId: o.id,
    amount: Math.round((total / 2) * 100) / 100,
    method: 'upi',
    transactionReference: 'UPI-1',
    idempotencyKey: key(),
  });
  expect(await points()).toBe(0);
  const due = Number((await orderOf(o.id)).balanceDue);
  await seed.host.call('POST', `${biz()}/payments`, {
    orderId: o.id,
    amount: due,
    method: 'upi',
    transactionReference: 'UPI-2',
    idempotencyKey: key(),
  });
  const earned = await points();
  expect(earned).toBeGreaterThan(0);
  expect((await orderOf(o.id)).status).not.toBe('completed');
  // Completing it later earns nothing more.
  await seed.host
    .call('PATCH', `${biz()}/orders/${o.id}/status`, { status: 'completed' })
    .catch(() => undefined);
  expect(await points()).toBe(earned);
});

test('P2-13: a card payment refunded in cash needs a reason, and warns', async () => {
  const o = await order('takeaway', [line(seed.items.cola, 'Cola (bottled)', 60)]);
  const total = Number(o.balanceDue);
  const p = await seed.host.call<{ payment: { id: string } }>('POST', `${biz()}/payments`, {
    orderId: o.id,
    amount: total,
    method: 'card',
    transactionReference: 'AUTH-77',
    idempotencyKey: key(),
  });
  const bare = await raw(seed.manager, 'POST', `${biz()}/payments/${p.payment.id}/refund`, {
    amount: 10,
    refundMethod: 'cash',
    idempotencyKey: key(),
  });
  expect(bare.status).toBe(400);
  expect(bare.body.code).toBe('REFUND_CASH_REASON_REQUIRED');
  const ok = await seed.manager<{ refundWarning?: { code: string; paidBy: string } }>(
    'POST',
    `${biz()}/payments/${p.payment.id}/refund`,
    { amount: 10, refundMethod: 'cash', reason: 'Card machine down', idempotencyKey: key() },
  );
  expect(ok.refundWarning).toMatchObject({ code: 'REFUND_CASH_FOR_NON_CASH', paidBy: 'card' });
});

test('P2-13 UI: the refund dialog warns and asks for a reason before a card payment goes back in cash', async ({
  page,
}) => {
  const o = await order('takeaway', [line(seed.items.thali, 'Veg thali', 280)]);
  const total = Number(o.balanceDue);
  await seed.host.call('POST', `${biz()}/payments`, {
    orderId: o.id,
    amount: total,
    method: 'card',
    transactionReference: 'AUTH-88',
    idempotencyKey: key(),
  });
  await signIn(page, seed.host.email);
  await passConsent(page);
  await page.goto(`${seed.host.business.base}/orders/${o.id}`);
  await page.getByRole('button', { name: 'More for the Card payment' }).click();
  await page.getByRole('menuitem', { name: /Refund/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('radio', { name: /Cash/ }).click();
  await expect(dialog.locator('[data-refund-cash-warning]')).toContainText(
    'This payment was not made in cash',
  );
  const review = dialog.getByRole('button', { name: /Review/ });
  await expect(review).toBeDisabled();
  await dialog
    .getByRole('textbox', { name: 'Reason (required)' })
    .fill('Card machine down, guest asked for cash');
  await expect(review).toBeEnabled();
});

test('P0-3 UI: the till says the drawer is closed and offers to open it', async ({ page }) => {
  // A business that keeps drawers, with none open now.
  const cur = await drawer();
  if (!cur.session) await seed.host.call('POST', `${biz()}/cash-drawer/open`, { openingAmount: 0 });
  const open = await drawer();
  await seed.host.call('POST', `${biz()}/cash-drawer/close`, {
    actualAmount: Math.max(0, open.session?.expectedAmount ?? 0),
    notes: 'End of test',
  });
  const o = await order('takeaway', [line(seed.items.cola, 'Cola (bottled)', 60)], {}, seed.staff);
  await signIn(page, seed.staffEmail);
  await passConsent(page);
  await page.goto(`${seed.host.business.base}/orders/${o.id}`);
  await page.getByRole('button', { name: 'Take payment' }).first().click();
  await page.getByRole('button', { name: /^Record .* cash$/ }).click();
  await expect(page.getByText('The cash drawer is closed')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the drawer' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Record as late cash' })).toHaveCount(0);
  expect(Number((await orderOf(o.id)).balanceDue)).toBeGreaterThan(0);
});

/** Cookie header for a raw fetch (CSV export) as this user. */
async function cookieHeaders(email: string): Promise<Record<string, string>> {
  const { PASSWORD, API_URL, BASE_URL } = await import('./support');
  const res = await fetch(`${API_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const cookies = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { cookie: cookies, origin: BASE_URL };
}
