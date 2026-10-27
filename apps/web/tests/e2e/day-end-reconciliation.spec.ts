import { expect, test } from '@playwright/test';
import { member, apiSession, type Call, type Owner } from './catalog-fixtures';
import { enableFeature } from './loyalty-fixtures';
import { restaurantOwner, upgradeToPro } from './orders-fixtures';
import { registerForGst, seedGstMenu, type GstMenu } from './gst-fixtures';

/**
 * QA fix PR 2: a restaurant's day closes to the paisa (2026-10-20 audit,
 * tmp-inv/qa-audit/REPORT.md). A GST-registered restaurant with a 10 %
 * service charge sells dine-in and takeaway by cash, card (with a tip), UPI
 * and a split, refunds part of a cash bill, and then every report agrees:
 *
 *   payments taken = invoices issued = analytics = GST
 *   drawer expected cash = opening float + cash payments − cash refunds
 *   tips beside all of it, in none of it
 */

const key = () => `day-${crypto.randomUUID()}`;
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const paise = (n: number) => Math.round(n * 100);

let host: Owner;
let staff: Call;
let menu: GstMenu;
const biz = () => `/api/v1/business/${host.business.id}`;

type Pricing = { subtotal: number; serviceCharge: number; taxAmount: number; total: number };
const sold: { id: string; pricing: Pricing; orderType: string }[] = [];
let cashIn = 0;
let cashOut = 0;
let tips = 0;
let refunded = 0;

async function sell(
  orderType: 'dine_in' | 'takeaway',
  items: { menuItemId: string; name: string; quantity: number; basePrice: number }[],
) {
  const r = await staff<{ order: { id: string } }>('POST', `${biz()}/orders`, {
    orderType,
    items,
    idempotencyKey: key(),
  });
  const o = await host.call<{ order?: { pricing: Pricing } } & { pricing: Pricing }>(
    'GET',
    `${biz()}/orders/${r.order.id}`,
  );
  const pricing = (o.order ?? o).pricing;
  sold.push({ id: r.order.id, pricing, orderType });
  return { id: r.order.id, total: Number(pricing.total) };
}
async function pay(
  orderId: string,
  amount: number,
  method: 'cash' | 'card' | 'upi',
  extra: Record<string, unknown> = {},
) {
  const r = await staff<{ payment: { id: string } }>('POST', `${biz()}/payments`, {
    orderId,
    amount,
    method,
    ...(method === 'cash'
      ? { cashReceived: amount }
      : { transactionReference: `REF-${Math.floor(Math.random() * 1e8)}` }),
    idempotencyKey: key(),
    ...extra,
  });
  if (method === 'cash') cashIn += paise(amount);
  return r.payment.id;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  host = await restaurantOwner('dayend', 'Day End Kitchen');
  await upgradeToPro(host);
  await enableFeature(host, 'full-analytics').catch(() => undefined);
  await registerForGst(host, 10);
  menu = await seedGstMenu(host);
  const s = await member(host, 'dayend-staff', 'staff');
  staff = await apiSession(s.email);
});

test('a day of sales reconciles: payments = invoices = analytics = GST; drawer = cash payments', async () => {
  test.setTimeout(180_000);
  await staff('POST', `${biz()}/cash-drawer/open`, { openingAmount: 1000 });

  const thali = { menuItemId: menu.thali, name: 'Veg thali', basePrice: 280 };
  const biryani = { menuItemId: menu.biryani, name: 'Hyderabadi biryani', basePrice: 360 };
  const cola = { menuItemId: menu.cola, name: 'Cola (bottled)', basePrice: 60 };

  // 1. Dine-in, cash (service charge applies).
  const a = await sell('dine_in', [
    { ...thali, quantity: 2 },
    { ...cola, quantity: 1 },
  ]);
  await pay(a.id, a.total, 'cash');
  // 2. Takeaway, card with a ₹25 tip.
  const b = await sell('takeaway', [{ ...biryani, quantity: 1 }]);
  await pay(b.id, b.total, 'card', { tipAmount: 25 });
  tips += paise(25);
  // 3. Takeaway, UPI.
  const c = await sell('takeaway', [{ ...cola, quantity: 2 }]);
  await pay(c.id, c.total, 'upi');
  // 4. Dine-in, split: ₹100 cash + the rest by card.
  const d = await sell('dine_in', [{ ...thali, quantity: 1 }]);
  await staff('POST', `${biz()}/payments/split`, {
    orderId: d.id,
    idempotencyKey: key(),
    payments: [
      { method: 'cash', amount: 100, cashReceived: 100 },
      { method: 'card', amount: Math.round((d.total - 100) * 100) / 100 },
    ],
  });
  cashIn += paise(100);
  // 5. Dine-in, cash; then ₹50 handed back in cash (a manager's refund).
  const e = await sell('dine_in', [
    { ...biryani, quantity: 1 },
    { ...cola, quantity: 1 },
  ]);
  const ePay = await pay(e.id, e.total, 'cash');
  await host.call('POST', `${biz()}/payments/${ePay}/refund`, {
    amount: 50,
    refundMethod: 'cash',
    reason: 'Cola was flat',
    idempotencyKey: key(),
  });
  cashOut += paise(50);
  refunded += paise(50);

  // Service charge only on the dine-in bills (QA P0-4).
  for (const s of sold) {
    if (s.orderType === 'dine_in') expect(s.pricing.serviceCharge).toBeGreaterThan(0);
    else expect(s.pricing.serviceCharge).toBe(0);
  }
  const invoiced = sold.reduce((sum, s) => sum + paise(s.pricing.total), 0);
  const invoicedTax = sold.reduce((sum, s) => sum + paise(s.pricing.taxAmount), 0);
  const serviceCharge = sold.reduce((sum, s) => sum + paise(s.pricing.serviceCharge), 0);

  // Every bill is invoiced (paid in full).
  for (const s of sold) {
    const o = await host.call<
      { order?: { paymentStatus: string; invoiceNumber: string | null } } & {
        paymentStatus: string;
        invoiceNumber: string | null;
      }
    >('GET', `${biz()}/orders/${s.id}`);
    const row = o.order ?? o;
    expect(['paid', 'partially_refunded']).toContain(row.paymentStatus);
    expect(row.invoiceNumber).toBeTruthy();
  }

  // Payments taken = invoices issued; tips beside, not in.
  const pay$ = await host.call<{
    summary: {
      grossAmount: number;
      refundedAmount: number;
      netAmount: number;
      tipsAmount: number;
      byMethod: Record<string, { gross: number; tips: number }>;
    };
  }>('GET', `${biz()}/payments/summary?from=${today()}&to=${today()}`);
  expect(paise(pay$.summary.grossAmount)).toBe(invoiced);
  expect(paise(pay$.summary.refundedAmount)).toBe(refunded);
  expect(paise(pay$.summary.netAmount)).toBe(invoiced - refunded);
  expect(paise(pay$.summary.tipsAmount)).toBe(tips);
  expect(paise(pay$.summary.byMethod.card!.tips)).toBe(tips);
  expect(paise(pay$.summary.byMethod.cash!.gross)).toBe(cashIn);

  // GST: the invoices' value and tax; the heads (each rounded on its own) sum to the tax.
  const gst = await host.call<{
    summary: {
      orderCount: number;
      invoiceValue: number;
      totalTaxableValue: number;
      totalTaxCollected: number;
      cgstCollected: number;
      sgstCollected: number;
      igstCollected: number;
      hsnSummary: { hsnCode: string; totalTax: number }[];
      net: { totalTax: number };
    };
  }>('GET', `${biz()}/tax/gst-summary?from=${today()}&to=${today()}`);
  const inv = gst.summary;
  expect(inv.orderCount).toBe(sold.length);
  expect(paise(inv.invoiceValue)).toBe(invoiced);
  expect(paise(inv.totalTaxCollected)).toBe(invoicedTax);
  expect(paise(inv.cgstCollected) + paise(inv.sgstCollected) + paise(inv.igstCollected)).toBe(
    paise(inv.totalTaxCollected),
  );
  expect(paise(inv.totalTaxableValue) + paise(inv.totalTaxCollected)).toBe(invoiced);
  // The HSN summary adds up to the same tax (QA P1-9).
  expect(gst.summary.hsnSummary.reduce((s, h) => s + paise(h.totalTax), 0)).toBe(
    paise(inv.totalTaxCollected),
  );

  // Analytics: the same sales, the same tax, the same service charge.
  const report = await host.call<{
    summary: {
      grossSales: number;
      refunds: number;
      netSales: number;
      tax: number;
      invoiceTax: number;
      creditNoteTax: number;
      serviceCharge: number;
      bills: number;
    };
    reconciliation: {
      itemSales: number;
      lineDiscounts: number;
      discounts: number;
      pointsDiscount: number;
      serviceCharge: number;
      tax: number;
      taxIncluded: number;
      taxAdded: number;
      deliveryFees: number;
      refunds: number;
      other: number;
      netSales: number;
    };
  }>('GET', `${biz()}/analytics/report?from=${today()}&to=${today()}`);
  expect(report.summary.bills).toBe(sold.length);
  // Tax on the invoices, less the credit note's share of the refund = GST's net.
  expect(paise(report.summary.invoiceTax)).toBe(invoicedTax);
  expect(paise(report.summary.tax)).toBe(
    paise(report.summary.invoiceTax) - paise(report.summary.creditNoteTax),
  );
  expect(paise(report.summary.tax)).toBe(paise(gst.summary.net.totalTax));
  expect(paise(report.summary.serviceCharge)).toBe(serviceCharge);
  expect(paise(report.summary.refunds)).toBe(refunded);
  const r = report.reconciliation;
  expect(paise(r.other)).toBe(0);
  // QA-F3 DSH-5: only tax added on top of the prices is a step of the sum.
  expect(paise(r.taxAdded)).toBe(paise(r.tax) - paise(r.taxIncluded));
  expect(
    paise(r.itemSales) -
      paise(r.lineDiscounts) -
      paise(r.discounts) -
      paise(r.pointsDiscount) +
      paise(r.serviceCharge) +
      paise(r.taxAdded) +
      paise(r.deliveryFees) -
      paise(r.refunds) +
      paise(r.other),
  ).toBe(paise(r.netSales));
  // Net sales = what the payments hold.
  expect(paise(r.netSales)).toBe(invoiced - refunded);

  // The drawer: opening + every cash payment (incl. the split's cash) − cash refunds.
  const cur = await host.call<{
    session: {
      expectedAmount: number;
      totals: { salesTotal: number; refundsTotal: number; tipsTotal: number };
    };
  }>('GET', `${biz()}/cash-drawer/current`);
  expect(paise(cur.session.totals.salesTotal)).toBe(cashIn);
  expect(paise(cur.session.totals.refundsTotal)).toBe(cashOut);
  expect(paise(cur.session.totals.tipsTotal)).toBe(0);
  expect(paise(cur.session.expectedAmount)).toBe(paise(1000) + cashIn - cashOut);

  // The opener closes it on the count: no variance.
  const closed = await staff<{ session: { status: string } }>(
    'POST',
    `${biz()}/cash-drawer/close`,
    {
      actualAmount: cur.session.expectedAmount,
    },
  );
  expect(closed.session.status).toBe('closed');
  const last = await host.call<{ lastClosed: { difference: number } | null }>(
    'GET',
    `${biz()}/cash-drawer/current`,
  );
  expect(last.lastClosed?.difference).toBe(0);
});
