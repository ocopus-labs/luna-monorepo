/**
 * What each staff member earned on an order, as a pure function.
 *
 * No Prisma, no Nest, no clock. The order-creation transaction is the worst
 * place in this codebase to be debugging arithmetic, so the arithmetic does not
 * live there — `OrderService` loads the rates, calls this, and writes what it
 * returns. Same shape as `appointment/availability.ts`.
 */

export type CommissionRateType = 'percentage' | 'flat';

export interface CommissionRate {
  type: CommissionRateType;
  value: number;
}

/** One order line, as far as commission is concerned. */
export interface CommissionLine {
  menuItemId: string | null;
  name: string;
  /**
   * The line total: quantity and modifiers included, order-level discount and
   * tax not. See `COMMISSION_BASIS` below — this choice is the one thing here
   * a salon owner may want to argue with.
   */
  amount: number;
  quantity: number;
  /** The `BusinessUser` who performed it. Null earns nothing. */
  staffId: string | null;
  /** The catalog row's own rate, if it sets one. */
  serviceRate?: CommissionRate | null;
  /**
   * RX-20: the line's category rate in this outlet
   * (`commission_category_rates`). Between the item's own rate and the
   * member's: an item rate wins over it, it wins over the member's.
   */
  categoryRate?: CommissionRate | null;
  /** RX-20: the order line (`orders.items[].id`), stored so a return can reverse it. */
  orderLineId?: string | null;
}

export interface CommissionInput {
  lines: CommissionLine[];
  /** Default rate per `BusinessUser` id. Absent or null means not on commission. */
  staffRates: Record<string, CommissionRate | null | undefined>;
}

export interface CommissionEarning {
  businessUserId: string;
  menuItemId: string | null;
  itemName: string;
  basisAmount: number;
  rateType: CommissionRateType;
  rateValue: number;
  amount: number;
  /** Which rule won. */
  source: CommissionSource;
  /** RX-20: the order line earned on, when the caller named it. */
  orderLineId?: string;
}

/** Which rate a commission row was computed with. */
export type CommissionSource = 'service' | 'category' | 'staff';

/**
 * **Commission is computed on the line total, before any order-level discount.**
 *
 * Deliberate, and the first thing to revisit. Apportioning a whole-bill
 * discount across lines is not an arithmetic problem, it is a policy one — does
 * a manager's goodwill discount come out of the stylist's commission or the
 * salon's margin? Both answers are defensible and salons disagree, so this
 * makes no guess: it computes on the line, and stores `basisAmount` on every
 * row so the figure is never something anyone has to reconstruct.
 *
 * Consequence worth stating plainly: a salon that discounts heavily and pays on
 * commission is over-paying against net revenue until this is settled.
 */
export const COMMISSION_BASIS = 'line total, pre-discount, pre-tax';

/**
 * RX-20 retail rules (retail-erp-plan §8 Q10): a salesperson's commission is
 * on the line's **net taxable value** (after its line discount and its share
 * of the order discount, before tax), the value a return refunds, so a return
 * reverses exactly what was earned. The appointment path above keeps its
 * pre-discount basis; `basisAmount` on every row says which was used.
 */
export const SALES_COMMISSION_BASIS = 'line net taxable value, pre-tax';

/** Money, to the minor unit. Everything stored is `DECIMAL(10,2)`. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Which rate applies to a line.
 *
 * The service rate wins when the catalog sets one, because putting a rate on a
 * service is an explicit statement about that service. Note the `!= null`
 * rather than a truthiness check: a service rate of **0** is a real
 * configuration meaning "this row earns nothing", and it must override a
 * stylist's 40% rather than fall through to it.
 */
function rateFor(
  line: CommissionLine,
  staffRates: CommissionInput['staffRates'],
): { rate: CommissionRate; source: CommissionSource } | null {
  const service = line.serviceRate;
  if (service && service.value != null) {
    return { rate: service, source: 'service' };
  }
  const category = line.categoryRate;
  if (category && category.value != null) {
    return { rate: category, source: 'category' };
  }
  const staff = line.staffId ? staffRates[line.staffId] : null;
  if (staff && staff.value != null) {
    return { rate: staff, source: 'staff' };
  }
  return null;
}

function amountFor(rate: CommissionRate, line: CommissionLine): number {
  if (rate.type === 'percentage') {
    return round2((line.amount * rate.value) / 100);
  }
  // Flat is per unit, not per line. Two haircuts at a flat 200 each is 400 —
  // `line.amount` already carries the quantity, so this must too or the two
  // rate types would disagree about what a line of quantity 2 means.
  return round2(rate.value * line.quantity);
}

/**
 * Commission rows for an order. One row per earning line; lines that earn
 * nothing produce nothing.
 *
 * A line with no staff, no applicable rate, or a rate that works out to zero is
 * omitted rather than written as a zero. A salon that has configured no
 * commission should see an empty report, not pages of ₹0.00 — and an explicit
 * zero on one service should not clutter every payslip either.
 */
export function calculateCommissions(
  input: CommissionInput,
): CommissionEarning[] {
  const earnings: CommissionEarning[] = [];

  for (const line of input.lines) {
    if (!line.staffId) continue;

    const applicable = rateFor(line, input.staffRates);
    if (!applicable) continue;

    const { rate, source } = applicable;
    if (rate.type !== 'percentage' && rate.type !== 'flat') continue;
    if (!Number.isFinite(rate.value) || rate.value <= 0) continue;
    if (!Number.isFinite(line.amount)) continue;

    const amount = amountFor(rate, line);
    if (amount <= 0) continue;

    earnings.push({
      businessUserId: line.staffId,
      menuItemId: line.menuItemId,
      itemName: line.name,
      basisAmount: round2(line.amount),
      rateType: rate.type,
      rateValue: rate.value,
      amount,
      source,
      ...(line.orderLineId && { orderLineId: line.orderLineId }),
    });
  }

  return earnings;
}
