/**
 * The brand seed's ERP extras (`SeedExtras`), each through its real service
 * inside the day it belongs to:
 *
 * - the warehouse's books and central buying (`extras-dc.ts`);
 * - brand schemes and the month close (`extras-schemes.ts`);
 * - every store, every day (here): gift vouchers sold and redeemed, store
 *   credit topped up and spent, loyalty points on bills with a customer,
 *   on-account B2B sales up to each buyer's limit and receipts against
 *   them, alteration tickets (received → in progress → ready → collected),
 *   and rent, salaries and power as expenses.
 *
 * Customer data stays in the encrypted `Customer` domain (the services
 * write it); nothing here copies a name or phone anywhere else.
 */
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import {
  actor,
  ctxDay,
  oid,
  round2,
  type Ctx,
  type Bill,
  type CustomerMap,
  type SeedExtras,
  type Shop,
  type StoreState,
} from './context';
import { pickLines, placeSale } from './sales';
import { DAY_MS } from './time-shift';
import { extrasWiring, type Wired } from './extras-wiring';
import { queueCentralBuying, queueDcBooks } from './extras-dc';
import { closeLastMonth, queueSchemes } from './extras-schemes';
import type { DemoOutlet } from './spec';

type Tenders = Array<Record<string, unknown>>;

/** A store's running stored value, receivables and open tickets. */
interface StoreExtras {
  vouchers: Array<{ code: string; balance: number }>;
  wallets: Map<string, number>;
  /** On-account balance per B2B customer, and its limit. */
  owed: Map<string, { balance: number; limit: number }>;
  tickets: Ticket[];
  expenseCategories: Record<string, string>;
}

interface Ticket {
  id: string;
  dueAgo: number;
  status: string;
}

/** One store's extras on one day. */
interface Day {
  shop: Shop;
  w: Wired;
  x: StoreExtras;
  daysAgo: number;
}

/** Styles a tailor alters (hems, waists, sleeves, fittings). */
const ALTERABLE: Record<string, string[]> = {
  'nv-jeans': ['hem', 'taper'],
  'nv-chino': ['hem', 'waist'],
  'nv-wjeans': ['hem'],
  'nv-cigarette': ['hem', 'length'],
  'nv-kurta': ['sleeves', 'length'],
  'nv-kurtaset': ['fitting'],
  'nv-anarkali': ['fitting', 'length'],
  'nv-bandhgala': ['fitting', 'sleeves'],
  'nv-sherwani': ['fitting'],
  'nv-blouse': ['fitting'],
  'nv-lehenga': ['fitting', 'length'],
};

/** Monthly running costs per store (₹, scaled by the store's footfall). */
const EXPENSES = [
  { key: 'rent', name: 'Rent', day: '01', title: 'Shop rent', amount: 185000 },
  {
    key: 'salaries',
    name: 'Salaries',
    day: '01',
    title: 'Store team salaries',
    amount: 142000,
  },
  {
    key: 'power',
    name: 'Electricity',
    day: '05',
    title: 'Electricity bill',
    amount: 21500,
  },
] as const;

export function brandExtras(): SeedExtras {
  let w: Wired;
  const stores = new Map<string, StoreExtras>();
  const of = (st: StoreState) => stores.get(st.outlet.key);
  return {
    prepare: async (ctx, variants, customers) => {
      w = extrasWiring(ctx);
      for (const o of ctx.stores) {
        stores.set(o.key, await prepareStore(ctx, { w, o, customers }));
      }
      queueDcBooks(ctx, w);
      queueCentralBuying(ctx, w, variants);
      queueSchemes(ctx, w);
    },
    storeDay: (shop, daysAgo) => storeDay({ shop, w, x: of(shop.st), daysAgo }),
    b2bTender: (shop, sale) => onAccount(of(shop.st), sale),
    afterSale: async (shop, bill) => {
      // Points on every retail bill with a customer (the earn the API's
      // order hook makes; the seed's services run without it).
      const id = bill.customerId;
      if (!id || of(shop.st).owed.has(id)) return;
      await w.loyalty.awardPointsForOrder(shop.st.id, id, bill.orderId);
    },
    finish: (ctx) => closeLastMonth(ctx, w),
  };
}

async function storeDay(day: Day): Promise<void> {
  await expensesOf(day);
  await sellVoucher(day);
  await topUpWallet(day);
  await redeemVoucher(day);
  await spendWallet(day);
  await receiptsDay(day);
  for (const t of dueTickets(day)) await advanceTicket(day, t);
  await openTicket(day);
}

/** On account up to the buyer's limit (RX-31); null = paid by card. */
function onAccount(
  x: StoreExtras,
  sale: { customerId: string; total: number },
): Tenders | null {
  const acct = x.owed.get(sale.customerId);
  if (!acct || acct.balance + sale.total > acct.limit) return null;
  acct.balance = round2(acct.balance + sale.total);
  return [{ method: 'on_account', amount: sale.total }];
}

// ── Setup ────────────────────────────────────────────────────────────────

async function prepareStore(
  ctx: Ctx,
  p: { w: Wired; o: DemoOutlet; customers: CustomerMap },
): Promise<StoreExtras> {
  const id = oid(ctx, p.o.key);
  await p.w.loyalty.updateSettings(
    id,
    {
      enabled: true,
      pointsPerUnit: 0.01,
      redemptionRate: 1,
      minimumRedemption: 100,
      pointsExpiryDays: 365,
    },
    ctx.owner.id,
  );
  return {
    vouchers: [],
    wallets: new Map(),
    owed: await creditLimits(ctx, p),
    tickets: [],
    expenseCategories: await expenseCategories(ctx, id),
  };
}

/** Each business buyer's credit limit (RX-31), for on-account bills. */
async function creditLimits(
  ctx: Ctx,
  p: { w: Wired; o: DemoOutlet; customers: CustomerMap },
): Promise<StoreExtras['owed']> {
  const owed: StoreExtras['owed'] = new Map();
  const buyers = ctx.spec.buyers.filter((b) => b.outlet === p.o.key);
  for (const [i, b] of buyers.entries()) {
    if (!b.creditLimit) continue;
    const customerId = p.customers.get(p.o.key).b2b[i];
    await p.w.receivables.updateCredit(
      oid(ctx, p.o.key),
      customerId,
      { creditLimit: b.creditLimit, creditDays: b.creditDays ?? 30 },
      { userId: ctx.owner.id, role: 'manager' },
    );
    owed.set(customerId, { balance: 0, limit: b.creditLimit });
  }
  return owed;
}

async function expenseCategories(
  ctx: Ctx,
  businessId: string,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of EXPENSES) {
    const row = await ctx.prisma.expenseCategory.create({
      data: { businessId, name: e.name, color: '#64748b' },
    });
    out[e.key] = row.id;
  }
  return out;
}

// ── Each day ─────────────────────────────────────────────────────────────

/** The real calendar day: the time shift moves it to the history day. */
const today = (ctx: Ctx) => formatDateOnlyInTz(new Date(), ctx.spec.tz);
const managerOf = (shop: Shop) =>
  actor(shop.ctx, shop.ctx.spec.outletTeam(shop.st.outlet).manager, 'manager');
const staffOf = (shop: Shop) => ({
  userId: managerOf(shop).userId,
  role: 'manager',
});
const keyOf = (day: Day, what: string) =>
  `${day.shop.ctx.spec.prefix}-${day.shop.st.outlet.key}-${day.daysAgo}-${what}`;

/** Rent and salaries on the 1st, power on the 5th. */
async function expensesOf(day: Day): Promise<void> {
  const { ctx, st } = day.shop;
  const dom = ctxDay(ctx, day.daysAgo).slice(8);
  for (const e of EXPENSES.filter((y) => y.day === dom)) {
    await day.w.expenses.create(
      st.id,
      {
        categoryId: day.x.expenseCategories[e.key],
        title: e.title,
        amount: round2(e.amount * st.outlet.weight),
        expenseDate: today(ctx),
        paymentMethod: 'bank_transfer',
      } as never,
      ctx.owner.id,
      undefined,
      'restaurant_owner',
    );
  }
}

async function sellVoucher(day: Day): Promise<void> {
  const { shop } = day;
  if (!shop.r.chance(0.22)) return;
  const amount = shop.r.pick([1000, 2000, 2500, 5000]);
  const gv = await day.w.storedValue.issueVoucher(
    shop.st.id,
    {
      amount,
      method: shop.r.pick(['upi', 'card'] as const),
      expiresOn: formatDateOnlyInTz(
        new Date(Date.now() + 365 * DAY_MS),
        shop.ctx.spec.tz,
      ),
      idempotencyKey: keyOf(day, 'gv'),
    },
    staffOf(shop),
  );
  if (gv.code) day.x.vouchers.push({ code: gv.code, balance: amount });
}

async function topUpWallet(day: Day): Promise<void> {
  const { shop } = day;
  if (!shop.r.chance(0.12)) return;
  const customerId = shop.r.pick(shop.st.customers.retail);
  const amount = shop.r.pick([2000, 3000, 5000]);
  await day.w.storedValue.topUp(
    shop.st.id,
    customerId,
    { amount, method: 'upi', idempotencyKey: keyOf(day, 'top') },
    staffOf(shop),
  );
  day.x.wallets.set(customerId, (day.x.wallets.get(customerId) ?? 0) + amount);
}

/** Stored value covers what it can; the rest is UPI. */
function withStoredValue(
  method: 'gift_voucher' | 'store_credit',
  use: number,
  extra: Record<string, unknown> = {},
) {
  return (total: number): Tenders => [
    { method, amount: Math.min(use, total), ...extra },
    ...(total > use ? [{ method: 'upi', amount: round2(total - use) }] : []),
  ];
}

async function redeemVoucher(day: Day): Promise<void> {
  const voucher = day.x.vouchers.find((v) => v.balance > 0);
  if (!voucher || !day.shop.r.chance(0.35)) return;
  const [v] = pickLines(day.shop, 1);
  if (!v) return;
  const bill = await placeSale(day.shop, [{ v, qty: 1 }], {
    asManager: true,
    payments: withStoredValue('gift_voucher', voucher.balance, {
      voucherCode: voucher.code,
    }),
  });
  voucher.balance = round2(
    voucher.balance - Math.min(voucher.balance, bill.total),
  );
}

async function spendWallet(day: Day): Promise<void> {
  const wallet = [...day.x.wallets].find(([, b]) => b > 0);
  if (!wallet || !day.shop.r.chance(0.3)) return;
  const [customerId, balance] = wallet;
  const [v] = pickLines(day.shop, 1);
  if (!v) return;
  const bill = await placeSale(day.shop, [{ v, qty: 1 }], {
    customerId,
    asManager: true,
    payments: withStoredValue('store_credit', balance),
  });
  day.x.wallets.set(
    customerId,
    round2(balance - Math.min(balance, bill.total)),
  );
}

/** Every ~10 days a buyer pays part of what it owes, by bank transfer. */
async function receiptsDay(day: Day): Promise<void> {
  if (day.daysAgo % 10 !== 4) return;
  const { ctx, st, r } = day.shop;
  for (const [customerId, acct] of day.x.owed) {
    if (acct.balance < 1000) continue;
    // The newest bills stay open (receivables ageing has something to show).
    const amount = Math.floor(acct.balance * r.pick([0.5, 0.6, 1]));
    await day.w.receivables.createReceipt(
      st.id,
      {
        customerId,
        amount,
        method: 'bank_transfer',
        reference: `UTR${r.int(10_000_000, 99_999_999)}`,
        idempotencyKey: keyOf(day, `cr-${customerId.slice(0, 8)}`),
      },
      { userId: ctx.owner.id, role: 'manager' },
    );
    acct.balance = round2(acct.balance - amount);
  }
}

// ── Alterations ─────────────────────────────────────────────────────────

const dueTickets = (day: Day) =>
  day.x.tickets.filter(
    (t) => t.status !== 'collected' && t.dueAgo >= day.daysAgo,
  );

const stillOpen = (bill: Bill) => !bill.b2b && !bill.returned;

/** A recent bill whose first piece is something a tailor alters. */
function alterable(shop: Shop) {
  for (const bill of [...shop.st.bills].reverse().slice(0, 6)) {
    const v = shop.variants.find((y) => y.id === bill.lines[0]?.variantId);
    const work = v && ALTERABLE[shop.ctx.spec.styles[v.styleIdx].id];
    if (work && stillOpen(bill)) return { bill, work };
  }
  return null;
}

async function openTicket(day: Day): Promise<void> {
  const { shop } = day;
  if (!shop.r.chance(0.4)) return;
  const pick = alterable(shop);
  if (!pick) return;
  const days = shop.r.int(2, 4);
  const ticket = await day.w.alterations.create(shop.st.id, managerOf(shop), {
    idempotencyKey: `${shop.ctx.spec.prefix}-alt-${pick.bill.orderId}`,
    orderId: pick.bill.orderId,
    orderItemId: pick.bill.lines[0].id,
    work: pick.work,
    tailorName: 'In-house tailor',
    dueDate: formatDateOnlyInTz(
      new Date(Date.now() + days * DAY_MS),
      shop.ctx.spec.tz,
    ),
    notifyCustomer: false,
    ...(pick.bill.customerId ? { customerId: pick.bill.customerId } : {}),
  } as never);
  // Altered: not returned later in the history.
  pick.bill.returned = true;
  day.x.tickets.push({
    id: ticket.id,
    dueAgo: day.daysAgo - days,
    status: 'received',
  });
}

const NEXT: Record<string, string> = {
  received: 'in_progress',
  in_progress: 'ready',
  ready: 'collected',
};

/**
 * Move a due ticket one step a day, stamping the history day: the time
 * shift only moves rows created in its window, so a later step on an
 * earlier ticket sets its own times (this seed's own rows only).
 */
async function advanceTicket(day: Day, t: Ticket): Promise<void> {
  const { shop, w } = day;
  const to = NEXT[t.status];
  // Today's ready garments wait for their customer.
  if (to === 'collected' && day.daysAgo === 0) return;
  if (to === 'collected')
    await w.alterations.collect(shop.st.id, managerOf(shop), t.id);
  else await w.alterations.move(shop.st.id, managerOf(shop), t.id, to as never);
  t.status = to;
  const at = new Date(`${ctxDay(shop.ctx, day.daysAgo)}T17:30:00+05:30`);
  await shop.ctx.prisma.$executeRaw`
    UPDATE alteration_tickets SET
      updated_at = ${at},
      ready_at = CASE WHEN ready_at > ${at} THEN ${at} ELSE ready_at END,
      collected_at = CASE WHEN collected_at IS NOT NULL THEN ${at} ELSE collected_at END
     WHERE id = ${t.id} AND business_id = ${shop.st.id}`;
}
