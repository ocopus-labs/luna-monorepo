// CH-9: OrderService.applyOfflinePriceAdjustmentTx (OFF-06, the §4.1
// fallback `offline_price_adjustment`) as named steps, in the payment's
// transaction and the statement order it always had: the order read →
// what may not be rewritten → the re-price gap → the pre-tax discount by
// bisection against the shared engine → discount row, audit → write.
import { v4 as uuidv4 } from 'uuid';
import { roundMoney } from 'src/lib/payments';
import type {
  OrderAuditEntry,
  OrderDiscount,
  OrderItem,
  OrderPricing,
} from '../interfaces';
import type {
  LockedOrder,
  OfflineAdjustmentInput,
  OrderPricingDeps,
} from '../interfaces/order-pricing.interface';

/** The order the payment is settling, and what it may write off. */
interface AdjustmentScope {
  input: OfflineAdjustmentInput;
  existing: LockedOrder;
  pricing: OrderPricing;
  active: OrderItem[];
}

/** The write-off found: pre-tax discount, its re-price, the drop. */
interface Adjustment {
  gap: number;
  discount: number;
  next: OrderPricing;
  amount: number;
}

type Blocker = (order: LockedOrder, pricing: OrderPricing) => unknown;

/**
 * Never rewrite an issued invoice, a coupon, points or a percentage
 * discount (it must keep scaling with the bill): the flag stays for the
 * manager instead. Checked in this order.
 */
const ADJUSTMENT_BLOCKERS: readonly Blocker[] = [
  (order) => order.status === 'cancelled',
  (order) => order.invoiceNumber,
  (_order, pricing) => pricing.coupon,
  (_order, pricing) => pricing.loyaltyRedemption,
  (_order, pricing) =>
    pricing.discountType === 'percentage' && Number(pricing.discountValue) > 0,
];

function adjustmentBlocked(order: LockedOrder, pricing: OrderPricing): boolean {
  return ADJUSTMENT_BLOCKERS.some((blocked) =>
    Boolean(blocked(order, pricing)),
  );
}

/** Σ (charged − captured unit price) × quantity over the lines on the bill. */
function repriceGap(active: OrderItem[]): number {
  let gap = 0;
  for (const i of active) {
    if (i.offlineCapturedUnitPrice === undefined) continue;
    const unit = i.quantity > 0 ? Number(i.totalPrice) / i.quantity : 0;
    gap += Math.max(0, unit - i.offlineCapturedUnitPrice) * i.quantity;
  }
  return roundMoney(gap);
}

function dueOf(scope: AdjustmentScope): number {
  const balance = Math.max(0, Number(scope.existing.balanceDue) || 0);
  return Math.min(scope.input.wanted, balance);
}

/** The bill re-priced with `paise` more fixed discount on the order's own. */
function pricedWith(
  scope: AdjustmentScope,
  paise: number,
  deps: Pick<OrderPricingDeps, 'repriceFrom'>,
): OrderPricing {
  const baseDiscount = Number(scope.pricing.discountAmount ?? 0);
  return deps.repriceFrom(
    {
      ...scope.pricing,
      discountType: 'fixed',
      discountValue: roundMoney(baseDiscount + paise / 100),
    },
    scope.active,
  );
}

/**
 * The pre-tax discount, in paise, found by bisection against the shared
 * engine itself (service charge on the discounted subtotal, per-line tax
 * rounding): the largest that lowers the total by no more than `due`,
 * never above the re-price gap.
 */
function largestDiscountPaise(
  gapPaise: number,
  due: number,
  dropOf: (paise: number) => number,
): number {
  let lo = 0;
  let hi = gapPaise;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (dropOf(mid) <= due + 0.0001) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function findAdjustment(
  scope: AdjustmentScope,
  gap: number,
  deps: Pick<OrderPricingDeps, 'repriceFrom'>,
): Adjustment | null {
  const due = dueOf(scope);
  if (due <= 0.005) return null;
  const before = Number(scope.pricing.total) || 0;
  const dropOf = (paise: number) =>
    roundMoney(before - (Number(pricedWith(scope, paise, deps).total) || 0));
  const lo = largestDiscountPaise(Math.round(gap * 100), due, dropOf);
  if (lo <= 0) return null;
  const next = pricedWith(scope, lo, deps);
  const amount = roundMoney(before - (Number(next.total) || 0));
  if (amount <= 0.005) return null;
  return { gap, discount: lo / 100, next, amount };
}

function pushAdjustmentRecords(scope: AdjustmentScope, adj: Adjustment) {
  const { existing, input } = scope;
  const discountsApplied =
    (existing.discountsApplied as unknown as OrderDiscount[]) || [];
  discountsApplied.push({
    id: uuidv4(),
    type: 'fixed',
    value: adj.discount,
    amount: adj.discount,
    reason: 'offline_price_adjustment',
  });
  const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
  auditTrail.push({
    action: 'order.offline_price_adjustment',
    performedBy: input.actor.userId,
    performedAt: new Date().toISOString(),
    details: {
      writtenOff: adj.amount,
      preTax: adj.discount,
      repriceGap: adj.gap,
      capturedAt: input.offline.capturedAt.toISOString(),
      deviceId: input.offline.deviceId,
    },
  });
  return { discountsApplied, auditTrail };
}

/** The lines lose their captured price, so a retry never writes off twice. */
function clearedLines(items: OrderItem[]): OrderItem[] {
  return items.map((i) => {
    if (i.offlineCapturedUnitPrice === undefined) return i;
    const rest = { ...i };
    delete rest.offlineCapturedUnitPrice;
    return rest;
  });
}

async function writeAdjustment(
  scope: AdjustmentScope,
  adj: Adjustment,
  deps: Pick<OrderPricingDeps, 'writeRepricedOrder'>,
): Promise<number> {
  const { input, existing } = scope;
  const records = pushAdjustmentRecords(scope, adj);
  await deps.writeRepricedOrder(input.tx, existing, input.actor.userId, {
    pricing: adj.next,
    discountsApplied: records.discountsApplied,
    auditTrail: records.auditTrail,
    items: clearedLines(existing.items as unknown as OrderItem[]),
  });
  if (adj.amount > 0) {
    input.offline.flags.add('offline_price_adjustment');
    input.offline.notes.priceAdjustment = adj.amount;
  }
  return adj.amount;
}

async function loadScope(
  input: OfflineAdjustmentInput,
): Promise<AdjustmentScope | null> {
  const existing = await input.tx.order.findFirst({
    where: {
      id: input.orderId,
      businessId: input.actor.businessId,
      deletedAt: null,
    },
  });
  if (!existing) return null;
  const pricing = existing.pricing as unknown as OrderPricing;
  if (adjustmentBlocked(existing, pricing)) return null;
  const items = existing.items as unknown as OrderItem[];
  const active = items.filter((i) => i.status !== 'cancelled');
  return { input, existing, pricing, active };
}

/**
 * A bill the server re-priced up after the guest paid it in full at the
 * device's figure is never charged to the guest. Runs inside the payment's
 * transaction (the order already locked by it), so the write-off and the
 * payment commit or roll back together, and a retried payment finds the
 * stamps cleared. Writes off at most `wanted` (tax-inclusive), and never
 * more than the re-price itself plus its tax, as a fixed discount added to
 * the order's own, re-priced through the shared engine; audited, flagged
 * on the payment's command. Returns the tax-inclusive amount written off.
 */
export async function applyOfflinePriceAdjustment(
  input: OfflineAdjustmentInput,
  deps: Pick<OrderPricingDeps, 'repriceFrom' | 'writeRepricedOrder'>,
): Promise<number> {
  if (!(input.wanted > 0.005) || input.offline.online) return 0;
  const scope = await loadScope(input);
  if (!scope) return 0;
  const gap = repriceGap(scope.active);
  if (gap <= 0.005) return 0;
  const adj = findAdjustment(scope, gap, deps);
  return adj ? writeAdjustment(scope, adj, deps) : 0;
}
