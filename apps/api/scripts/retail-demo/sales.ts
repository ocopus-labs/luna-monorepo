/**
 * The sales history, one day at a time: every store opens its drawer, sells
 * through `OrderService.createOrder` (instant sales with tenders, line
 * discounts, the order scheme, a salesperson, customers), takes back a
 * return or an exchange (`ReturnsService`), sometimes sells B2B, runs the
 * spec's extras, and closes its drawer. The day's work then moves back to
 * its date (`shiftWindow`) and its bills spread over opening hours.
 */
import { Prisma } from '@prisma/client';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import { rng, type Rng } from './data';
import {
  ctxDay,
  oid,
  pool,
  round2,
  stockByVariant,
  uid,
  variantsOf,
  type Bill,
  type Ctx,
  type CustomerMap,
  type Shop,
  type StoreState,
  type Variant,
} from './context';
import { istAt, shiftWindow } from './time-shift';
import type { DemoUser } from './spec';

type Tenders = Array<Record<string, unknown>>;
type Line = { v: Variant; qty: number; discountPct?: number };

const PAY_PROFILE = [
  'upi',
  'upi',
  'upi',
  'upi',
  'upi',
  'card',
  'card',
  'card',
  'cash',
  'cash',
  'split',
] as const;

/** Tenders a seeded return never refunds (stored value, credit). */
const NON_RETURNABLE = new Set([
  'store_credit',
  'gift_voucher',
  'on_account',
  'return_credit',
]);

async function storeState(
  ctx: Ctx,
  o: Ctx['stores'][number],
  customers: CustomerMap,
): Promise<StoreState> {
  const id = oid(ctx, o.key);
  const menu = await ctx.svc.reader.menu(id);
  const entitlement = await resolveEntitlement(ctx.prisma, id, ctx.now);
  return {
    outlet: o,
    id,
    stock: await stockByVariant(ctx.prisma, id),
    prices: new Map(
      variantsOf(ctx.spec, menu.items as never).map((v) => [v.id, v.price]),
    ),
    bills: [],
    quota: orderQuotaHintOf(entitlement, ctx.now),
    customers: customers.get(o.key),
  };
}

export async function seedSales(
  ctx: Ctx,
  sale: { variants: Variant[]; customers: CustomerMap; concurrency: number },
): Promise<void> {
  const states: StoreState[] = [];
  for (const o of ctx.stores)
    states.push(await storeState(ctx, o, sale.customers));
  ctx.states = states;
  for (let d = ctx.spec.historyDays; d >= 0; d--) {
    await sellHistoryDay(ctx, { ...sale, states, daysAgo: d });
    if (d % 10 === 0) ctx.lap(`sales: day -${d} done`);
  }
}

/** One day at every store (the day's hooks first), then moved to its date. */
async function sellHistoryDay(
  ctx: Ctx,
  day: {
    variants: Variant[];
    states: StoreState[];
    concurrency: number;
    daysAgo: number;
  },
): Promise<void> {
  const d = day.daysAgo;
  const key = ctxDay(ctx, d);
  const factor = ctx.spec.dayFactor(key, istAt(key, 12).getUTCDay());
  const from = new Date(Date.now() - 5);
  for (const hook of ctx.dayHooks.get(d) ?? []) await hook();
  await pool(day.states, day.concurrency, async (st) => {
    // One RNG per store per day, so parallel stores stay deterministic.
    const seed =
      ctx.spec.rngSeed + d * 97 + ctx.stores.indexOf(st.outlet) * 7919;
    await sellDay(
      { ctx, st, variants: day.variants, r: rng(seed) },
      { daysAgo: d, factor },
    );
  });
  if (d > 0) {
    const to = new Date(Date.now() + 5);
    const target = istAt(key, 10, 30);
    await shiftWindow(ctx, { from, to }, target.getTime() - from.getTime());
    await spreadOrders(ctx, key, {
      lo: target,
      closeMs: istAt(key, 21, 15).getTime(),
    });
    return;
  }
  // Today, live; spread over opening hours so far when the store is open.
  const until = Date.now() - 10 * 60_000;
  if (until > istAt(key, 10, 30).getTime() + 30 * 60_000) {
    await spreadOrders(ctx, key, { lo: from, closeMs: until });
  }
}

/** Spread the day's bills over opening hours (10:30 → close) per outlet. */
async function spreadOrders(
  ctx: Ctx,
  key: string,
  span: { lo: Date; closeMs: number },
): Promise<void> {
  const { prisma } = ctx;
  const open = istAt(key, 10, 30).getTime();
  const hi = new Date(span.lo.getTime() + 3 * 3600_000);
  const orders = await prisma.order.findMany({
    where: {
      businessId: { in: ctx.ids },
      createdAt: { gte: span.lo, lte: hi },
    },
    select: { id: true, businessId: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const moves = spreadMoves(orders, { open, close: span.closeMs });
  if (!moves.length) return;
  const values = Prisma.join(
    moves.map(
      (m) => Prisma.sql`(${m.id}::text, ${`${m.ms} milliseconds`}::interval)`,
    ),
  );
  await prisma.$executeRaw`
    UPDATE orders o SET
      created_at = o.created_at + m.d,
      updated_at = o.updated_at + m.d,
      invoiced_at = o.invoiced_at + m.d,
      supplied_at = o.supplied_at + m.d,
      actual_completion_time = o.actual_completion_time + m.d
      FROM (VALUES ${values}) AS m(id, d)
     WHERE o.id = m.id`;
  await prisma.$executeRaw`
    UPDATE payments p SET
      created_at = p.created_at + m.d,
      updated_at = p.updated_at + m.d
      FROM (VALUES ${values}) AS m(id, d)
     WHERE p.order_id = m.id`;
  // The day's drawers closed at closing time.
  await prisma.$executeRaw`
    UPDATE cash_drawer_sessions SET closed_at = ${istAt(key, 21, 40)}
     WHERE business_id = ANY(${ctx.ids}::text[]) AND status = 'closed'
       AND opened_at BETWEEN ${span.lo} AND ${hi}`;
}

/** Each outlet's bills evenly over [open, close] (pure). */
function spreadMoves(
  orders: Array<{ id: string; businessId: string; createdAt: Date }>,
  hours: { open: number; close: number },
): Array<{ id: string; ms: number }> {
  const by = new Map<string, typeof orders>();
  for (const o of orders)
    by.set(o.businessId, [...(by.get(o.businessId) ?? []), o]);
  const span = hours.close - hours.open;
  return [...by.values()].flatMap((list) =>
    list.map((o, i) => ({
      id: o.id,
      ms:
        hours.open +
        Math.round(((i + 0.5) / list.length) * span) -
        o.createdAt.getTime(),
    })),
  );
}

async function sellDay(
  shop: Shop,
  day: { daysAgo: number; factor: number },
): Promise<void> {
  const { ctx, st, r } = shop;
  const cashier = r.pick(ctx.spec.outletTeam(st.outlet).cashiers);
  await ctx.svc.drawers.openDrawer(st.id, uid(ctx, cashier), {
    openingAmount: 2000,
  });
  const live = day.daysAgo === 0 ? 0.5 : 1;
  const base = ctx.spec.billsPerDay * st.outlet.weight * day.factor * live;
  const n = Math.max(2, Math.round(base + (r.next() - 0.5) * 4));
  for (let i = 0; i < n; i++) await sellOne(shop);
  // ~3% of bills come back: a return for cash or an exchange.
  if (st.bills.length > 20 && r.chance(0.3))
    await returnOne(shop, r.chance(0.45));
  if (b2bDay(shop, day.daysAgo)) await sellB2b(shop);
  await ctx.run.extras?.storeDay(shop, day.daysAgo);
  if (day.daysAgo > 0) await closeDrawer(shop, cashier);
}

/** B2B: every ~9 days per store with business buyers. */
const b2bDay = (shop: Shop, daysAgo: number) =>
  shop.st.customers.b2b.length > 0 &&
  (daysAgo + shop.ctx.stores.indexOf(shop.st.outlet)) % 9 === 3;

async function closeDrawer(shop: Shop, cashier: DemoUser): Promise<void> {
  const { ctx, st } = shop;
  const cur = (await ctx.svc.drawers.getCurrentSession(st.id)) as {
    session?: { expectedAmount?: number | string };
  };
  const expected = Number(cur.session?.expectedAmount ?? 2000);
  await ctx.svc.drawers.closeDrawer(
    st.id,
    uid(ctx, cashier),
    { actualAmount: round2(expected) },
    { role: 'staff' },
  );
}

/** Up to `count` different variants the store has in stock. */
export function pickLines(shop: Shop, count: number): Variant[] {
  const { st, variants, r } = shop;
  const out: Variant[] = [];
  for (let tries = 0; out.length < count && tries < 40; tries++) {
    const v = r.pick(variants);
    const free =
      (st.stock.get(v.id) ?? 0) >= 1 && !out.some((x) => x.id === v.id);
    if (free) out.push(v);
  }
  return out;
}

const TENDER: Record<string, (r: Rng, total: number) => Tenders | null> = {
  cash: (_r, total) => [
    {
      method: 'cash',
      amount: total,
      cashReceived: Math.ceil(total / 100) * 100,
    },
  ],
  split: (_r, total) => {
    if (total <= 600) return null;
    const cash = Math.min(500, Math.floor(total / 2));
    return [
      { method: 'cash', amount: cash, cashReceived: cash },
      { method: 'upi', amount: round2(total - cash) },
    ];
  },
  card: (r, total) => [
    {
      method: 'card',
      amount: total,
      transactionReference: `TX${r.int(100000, 999999)}`,
    },
  ],
};

/** UPI-heavy: mostly UPI, then card, cash, split cash + UPI. */
export function tenders(r: Rng, total: number): Tenders {
  const kind = r.pick(PAY_PROFILE);
  return TENDER[kind]?.(r, total) ?? [{ method: 'upi', amount: total }];
}

export interface SaleExtra {
  customerId?: string;
  scheme?: boolean;
  payments?: (total: number) => Tenders;
  asManager?: boolean;
}

const priceOf = (st: StoreState, v: Variant) => st.prices.get(v.id) ?? v.price;

/** Who rings it up: a manager for discounts and schemes, else a cashier. */
function saleActor(shop: Shop, lines: Line[], extra: SaleExtra) {
  const team = shop.ctx.spec.outletTeam(shop.st.outlet);
  const manager = !!(
    extra.asManager ||
    extra.scheme ||
    lines.some((l) => l.discountPct)
  );
  const by = manager ? team.manager : shop.r.pick(team.cashiers);
  return { by, id: uid(shop.ctx, by), role: manager ? 'manager' : 'staff' };
}

/** `obj` when `cond`, else nothing to spread. */
const when = <T extends object>(cond: unknown, obj: T): T | object =>
  cond ? obj : {};

const lineItem = (st: StoreState) => (l: Line) => ({
  menuItemId: l.v.itemId,
  variantId: l.v.id,
  name: l.v.name,
  quantity: l.qty,
  basePrice: priceOf(st, l.v),
  ...when(l.discountPct, {
    discount: { type: 'percentage', value: l.discountPct },
  }),
});

function saleDto(shop: Shop, lines: Line[], extra: SaleExtra) {
  const { ctx, st, r } = shop;
  const team = ctx.spec.outletTeam(st.outlet);
  const salesStaff = r.chance(0.75);
  const salesStaffId = salesStaff ? uid(ctx, r.pick(team.cashiers)) : undefined;
  const { code, reason } = ctx.spec.scheme;
  return {
    orderType: 'counter',
    items: lines.map(lineItem(st)),
    ...when(salesStaffId, { salesStaffId }),
    ...when(extra.customerId, { customerId: extra.customerId }),
    ...when(extra.scheme, {
      discount: { type: 'percentage', value: 10, code, reason },
    }),
  } as Record<string, unknown>;
}

/** The bill's total as the server prices it (quoted when anything discounts). */
async function saleTotal(
  shop: Shop,
  sale: {
    dto: Record<string, unknown>;
    lines: Line[];
    by: { id: string; role: string };
  },
): Promise<number> {
  const discounted =
    !!sale.dto.discount || sale.lines.some((l) => l.discountPct);
  if (!discounted && !shop.ctx.quoteAll) {
    return round2(
      sale.lines.reduce((a, l) => a + priceOf(shop.st, l.v) * l.qty, 0),
    );
  }
  // The server's price after the discounts (quote without the customer).
  const { customerId: _c, ...priced } = sale.dto;
  void _c;
  const quote = await shop.ctx.svc.orders.quoteOrder(
    shop.st.id,
    priced as never,
    {
      role: sale.by.role,
      userId: sale.by.id,
    },
  );
  return round2((quote as { pricing: { total: number } }).pricing.total);
}

export async function placeSale(
  shop: Shop,
  lines: Line[],
  extra: SaleExtra = {},
): Promise<Bill> {
  const { ctx, st, r } = shop;
  const who = saleActor(shop, lines, extra);
  const dto = saleDto(shop, lines, extra);
  const total = await saleTotal(shop, { dto, lines, by: who });
  const pays = extra.payments ? extra.payments(total) : tenders(r, total);
  const res = (await ctx.svc.orders.createOrder(
    st.id,
    who.id,
    who.by.name,
    {
      ...dto,
      idempotencyKey: `${ctx.spec.prefix}-${st.outlet.key}-${r.int(1, 2 ** 30)}-${st.bills.length}`,
      settle: { payments: pays },
    } as never,
    { actorRole: who.role, quota: st.quota } as never,
  )) as unknown as {
    order: {
      id: string;
      items: Array<{ id: string; variantId?: string; quantity: number }>;
    };
  };
  for (const l of lines)
    st.stock.set(l.v.id, (st.stock.get(l.v.id) ?? 0) - l.qty);
  const bill: Bill = {
    orderId: res.order.id,
    lines: res.order.items.map((x) => ({
      id: x.id,
      variantId: x.variantId ?? '',
      qty: x.quantity,
    })),
    b2b: false,
    // Stored value or credit comes back the way it was paid: the history
    // only returns bills paid with money.
    returned: pays.some(
      (p) => typeof p.method === 'string' && NON_RETURNABLE.has(p.method),
    ),
    customerId: extra.customerId,
    total,
  };
  st.bills.push(bill);
  await ctx.run.extras?.afterSale?.(shop, bill);
  return bill;
}

/** 1 piece on most bills, then 2, sometimes 3. */
const lineCount = (r: Rng) => {
  if (r.chance(0.55)) return 1;
  return r.chance(0.7) ? 2 : 3;
};

async function sellOne(shop: Shop): Promise<void> {
  const { st, r } = shop;
  const picked = pickLines(shop, lineCount(r));
  if (!picked.length) return;
  const lineDiscount = r.chance(0.15);
  const discountPct = lineDiscount ? r.pick([10, 15, 20]) : undefined;
  const lines = picked.map((v, i) => ({
    v,
    qty: 1,
    ...when(i === 0 && discountPct, { discountPct }),
  }));
  const customer = r.chance(0.3);
  await placeSale(shop, lines, {
    customerId: customer ? r.pick(st.customers.retail) : undefined,
    scheme: !lineDiscount && r.chance(0.1),
  });
}

/** A uniform order: the spec's B2B styles in the sizes the store holds. */
function b2bLines(shop: Shop): Line[] {
  const { ctx, st, variants, r } = shop;
  const held = (v: Variant) => (st.stock.get(v.id) ?? 0) >= 2;
  const lines: Line[] = [];
  for (const v of variants.filter(
    (x) =>
      ctx.spec.b2bStyles.includes(ctx.spec.styles[x.styleIdx].id) && held(x),
  )) {
    if (lines.length >= 6) break;
    if (r.chance(0.5))
      lines.push({ v, qty: Math.min(st.stock.get(v.id) ?? 0, r.int(2, 4)) });
  }
  return lines;
}

async function sellB2b(shop: Shop): Promise<void> {
  const { ctx, r } = shop;
  const lines = b2bLines(shop);
  if (!lines.length) return;
  const customerId = r.pick(shop.st.customers.b2b);
  const card = (total: number) => [
    {
      method: 'card',
      amount: total,
      transactionReference: `TXB${r.int(10000, 99999)}`,
    },
  ];
  const bill = await placeSale(shop, lines, {
    customerId,
    asManager: true,
    payments: (total) =>
      ctx.run.extras?.b2bTender?.(shop, { customerId, total }) ?? card(total),
  });
  bill.b2b = true;
}

/** A bill to take back (not B2B, not already back, not the last three). */
function returnable(shop: Shop): { bill: Bill; v: Variant } | null {
  const candidates = shop.st.bills
    .filter((b) => !b.b2b && !b.returned)
    .slice(0, -3);
  if (!candidates.length) return null;
  const bill = candidates[Math.floor(shop.r.next() * candidates.length)];
  const v = shop.variants.find((x) => x.id === bill.lines[0].variantId);
  return v ? { bill, v } : null;
}

async function returnOne(shop: Shop, exchange: boolean): Promise<void> {
  const { ctx, st, r } = shop;
  const pick = returnable(shop);
  if (!pick) return;
  pick.bill.returned = true;
  const res = (await ctx.svc.returns.createReturn(
    st.id,
    uid(ctx, ctx.spec.outletTeam(st.outlet).manager),
    {
      orderId: pick.bill.orderId,
      lines: [{ orderLineId: pick.bill.lines[0].id, qty: 1, restock: true }],
      refundMethod: exchange ? 'exchange_credit' : 'cash',
      reason: exchange
        ? 'Size exchange'
        : r.pick(['Did not fit', 'Colour not as expected', 'Changed mind']),
      idempotencyKey: `${ctx.spec.prefix}-ret-${pick.bill.orderId}`,
    } as never,
    undefined,
    { role: 'manager' },
  )) as {
    salesReturn: { id: string; creditBalance?: string; totalValue: string };
  };
  st.stock.set(pick.v.id, (st.stock.get(pick.v.id) ?? 0) + 1);
  if (exchange) await exchangeFor(shop, pick.v, res.salesReturn);
}

/** The same style in another size (same tag), paid with the return credit. */
async function exchangeFor(
  shop: Shop,
  v: Variant,
  credit: { id: string; creditBalance?: string; totalValue: string },
): Promise<void> {
  const { st, variants } = shop;
  const price = priceOf(st, v);
  const swap = variants.find(
    (x) =>
      x.itemId === v.itemId &&
      x.id !== v.id &&
      priceOf(st, x) === price &&
      (st.stock.get(x.id) ?? 0) > 0,
  );
  const amount = Number(credit.creditBalance ?? credit.totalValue);
  if (!swap || amount <= 0) return;
  const pay = (total: number) => {
    const used = Math.min(total, amount);
    return [
      { method: 'return_credit', amount: used, returnCreditId: credit.id },
      ...(total > used
        ? [{ method: 'upi', amount: round2(total - used) }]
        : []),
    ];
  };
  await placeSale(shop, [{ v: swap, qty: 1 }], {
    asManager: true,
    payments: pay,
  });
}
