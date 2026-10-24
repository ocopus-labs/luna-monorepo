/**
 * Split bill (QA P2-1): one table's bill paid as several payments on the
 * **same order** (never new orders), either in equal parts or by item. Each
 * split is a normal payment whose `receipt.split` records the share it
 * covers: its lines, its part of the subtotal, discount, service charge, each
 * tax component and the delivery fee. The order's own pricing, GST and
 * invoice number are untouched; the invoice is issued once, by the payment
 * that settles the order, as for any bill.
 *
 * The share is computed from the stored order only (lines, pricing and its
 * per-line tax breakdown) and the shares earlier split payments recorded, so
 * the API re-computes it under the order lock and refuses an amount that
 * differs (never trusting the client's figure).
 *
 * Rounding: every component of a share is rounded to the paisa on its own;
 * CGST and SGST stay separate amounts, each rounded (as the bill's own
 * per-line tax is). The split that completes the bill takes exactly what is
 * left of each component, so the shares always add up to the order's
 * figures, and its total must equal the balance due.
 */
import { DELIVERY_FEE_TAX_LINE_ID } from './pricing-order-pricing';

export const SPLIT_MODES = ["equal", "items"] as const;
export type SplitMode = (typeof SPLIT_MODES)[number];

/** At most this many equal parts. */
export const MAX_SPLIT_PARTS = 20;

export type SplitRequest =
  | { readonly mode: "equal"; readonly parts: number }
  | {
      readonly mode: "items";
      readonly lines: readonly {
        readonly lineId: string;
        readonly quantity: number;
      }[];
    };

/** One line (or part of one) a split covers. */
export interface SplitShareLine {
  readonly lineId: string;
  readonly name: string;
  readonly quantity: number;
  /** The line's price for `quantity` (before discount, service and tax). */
  readonly amount: number;
}

export interface SplitTaxLine {
  /** CGST, SGST, IGST, VAT, … or `Tax` for a flat rate. */
  readonly name: string;
  readonly amount: number;
}

/** What one split payment covers (stored as `payments.receipt.split`). */
export interface SplitShare {
  readonly mode: SplitMode;
  /** 1-based number of this split among the order's splits. */
  readonly part: number;
  /** Equal mode: how many parts the bill is split into. */
  readonly parts?: number;
  /** Items mode: the lines this guest pays for. */
  readonly lines?: readonly SplitShareLine[];
  readonly subtotal: number;
  /** Discount and points redeemed, together. */
  readonly discount: number;
  readonly serviceCharge: number;
  readonly deliveryFee: number;
  readonly taxLines: readonly SplitTaxLine[];
  readonly taxAmount: number;
  /**
   * TAX-2: the part of `taxAmount` already inside this share's line prices
   * (tax-inclusive / MRP pricing), so `total` = subtotal − discount +
   * service charge + (taxAmount − taxIncluded) + delivery fee. Absent on a
   * tax-exclusive bill.
   */
  readonly taxIncluded?: number;
  readonly total: number;
  /** This split completes the bill. */
  readonly final: boolean;
}

/** The order as the split needs it: stored lines and stored pricing. */
export interface SplitOrderInput {
  readonly lines: readonly {
    readonly id: string;
    readonly name: string;
    readonly quantity: number;
    readonly totalPrice: number;
    readonly status?: string;
  }[];
  readonly pricing: {
    readonly subtotal?: number;
    readonly discountAmount?: number;
    readonly pointsDiscount?: number;
    readonly serviceCharge?: number;
    readonly deliveryFee?: number;
    readonly taxAmount?: number;
    readonly total?: number;
    /** TAX-2: some line prices included their tax (`taxIncluded` of it). */
    readonly taxInclusive?: boolean;
    readonly taxIncluded?: number;
    readonly taxBreakdown?: {
      readonly items?: readonly {
        readonly itemId: string;
        /** TAX-2: this line's price included its tax. */
        readonly taxInclusive?: boolean;
        readonly components: readonly {
          readonly name: string;
          readonly amount: number;
        }[];
      }[];
      readonly componentTotals?: Readonly<Record<string, number>>;
    } | null;
  };
  readonly balanceDue: number;
}

/** A payment already taken on the order, as the split rules read it. */
export interface SplitPriorPayment {
  readonly amount: number;
  /** Its `receipt.split`, or null for a plain payment. */
  readonly split: SplitShare | null;
}

export type SplitRefusal =
  /** A plain payment is already on the bill: pay the rest normally. */
  | "SPLIT_NOT_AVAILABLE"
  /** An earlier split used another mode, or another number of parts. */
  | "SPLIT_MODE_MISMATCH"
  /** Every part (equal) or every item (by item) is already paid. */
  | "SPLIT_ALREADY_PAID"
  /** No lines chosen, an unknown line, or more than is left of one. */
  | "SPLIT_LINES_INVALID"
  /** The bill changed so the shares no longer meet the balance due. */
  | "SPLIT_BALANCE_MISMATCH";

export type SplitOutcome =
  | { readonly ok: true; readonly share: SplitShare }
  | { readonly ok: false; readonly code: SplitRefusal };

/** Where the order's split stands, for the till's split screen. */
export interface SplitState {
  /** The mode earlier splits used; null before the first. */
  readonly mode: SplitMode | null;
  readonly parts: number | null;
  /** Splits already paid. */
  readonly paid: number;
  /** A plain payment is on the bill, so it can't be split any more. */
  readonly blocked: boolean;
  /** Each live line: how much of it is left to pay by item. */
  readonly lines: readonly {
    readonly lineId: string;
    readonly name: string;
    readonly quantity: number;
    readonly paidQuantity: number;
    /** Price per unit (line total ÷ quantity). */
    readonly unitAmount: number;
  }[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Split `amount` pro-rata to `weights`, exact to the paisa (as the pricing does). */
export function allocateExact(
  amount: number,
  weights: readonly number[],
): number[] {
  const totalWeight = weights.reduce((s, w) => s + w, 0);
  if (!(totalWeight > 0) || amount === 0) return weights.map(() => 0);
  const shares = weights.map((w) => r2((amount * w) / totalWeight));
  const drift = r2(amount - shares.reduce((s, v) => s + v, 0));
  if (drift !== 0) {
    let last = weights.length - 1;
    while (last > 0 && !(weights[last]! > 0)) last -= 1;
    shares[last] = r2(shares[last]! + drift);
  }
  return shares;
}

function liveLines(order: SplitOrderInput) {
  return order.lines.filter((l) => l.status !== "cancelled" && l.quantity > 0);
}

/** The order's tax components in a stable order (CGST, SGST, … or `Tax`). */
function orderTaxComponents(order: SplitOrderInput): SplitTaxLine[] {
  const totals = order.pricing.taxBreakdown?.componentTotals;
  if (totals && Object.keys(totals).length > 0) {
    return Object.entries(totals).map(([name, amount]) => ({
      name,
      amount: r2(num(amount)),
    }));
  }
  const tax = r2(num(order.pricing.taxAmount));
  return tax > 0 ? [{ name: "Tax", amount: tax }] : [];
}

interface Totals {
  subtotal: number;
  discount: number;
  serviceCharge: number;
  deliveryFee: number;
  tax: Map<string, number>;
  /** TAX-2: tax inside the line prices; null on a tax-exclusive bill. */
  taxIncluded: number | null;
}

function orderTotals(order: SplitOrderInput): Totals {
  return {
    subtotal: r2(num(order.pricing.subtotal)),
    discount: r2(
      num(order.pricing.discountAmount) + num(order.pricing.pointsDiscount),
    ),
    serviceCharge: r2(num(order.pricing.serviceCharge)),
    deliveryFee: r2(num(order.pricing.deliveryFee)),
    tax: new Map(orderTaxComponents(order).map((t) => [t.name, t.amount])),
    taxIncluded:
      order.pricing.taxInclusive === true
        ? r2(num(order.pricing.taxIncluded))
        : null,
  };
}

/** What earlier splits already covered, component by component. */
function priorTotals(prior: readonly SplitShare[]): Totals {
  const t: Totals = {
    subtotal: 0,
    discount: 0,
    serviceCharge: 0,
    deliveryFee: 0,
    tax: new Map(),
    taxIncluded: null,
  };
  for (const s of prior) {
    if (typeof s.taxIncluded === "number")
      t.taxIncluded = r2((t.taxIncluded ?? 0) + s.taxIncluded);
    t.subtotal = r2(t.subtotal + s.subtotal);
    t.discount = r2(t.discount + s.discount);
    t.serviceCharge = r2(t.serviceCharge + s.serviceCharge);
    t.deliveryFee = r2(t.deliveryFee + s.deliveryFee);
    for (const x of s.taxLines)
      t.tax.set(x.name, r2((t.tax.get(x.name) ?? 0) + x.amount));
  }
  return t;
}

function build(
  base: Omit<SplitShare, "taxAmount" | "total" | "taxLines" | "taxIncluded"> & {
    taxLines: SplitTaxLine[];
  },
  taxIncluded: number | null = null,
): SplitShare {
  const taxAmount = r2(base.taxLines.reduce((s, t) => s + t.amount, 0));
  // TAX-2: tax already inside the line prices is not added again.
  const added = taxIncluded === null ? taxAmount : r2(taxAmount - taxIncluded);
  const total = r2(
    Math.max(0, base.subtotal - base.discount + base.serviceCharge + added) +
      base.deliveryFee,
  );
  return {
    ...base,
    taxAmount,
    ...(taxIncluded !== null && { taxIncluded }),
    total,
  };
}

/** The remainder of every component after the earlier splits: the split that completes the bill. */
function remainderShare(
  order: SplitOrderInput,
  prior: readonly SplitShare[],
  head: Pick<SplitShare, "mode" | "part" | "parts" | "lines">,
): SplitShare {
  const all = orderTotals(order);
  const done = priorTotals(prior);
  return build({
    ...head,
    subtotal: r2(all.subtotal - done.subtotal),
    discount: r2(all.discount - done.discount),
    serviceCharge: r2(all.serviceCharge - done.serviceCharge),
    deliveryFee: r2(all.deliveryFee - done.deliveryFee),
    taxLines: [...all.tax].map(([name, amount]) => ({
      name,
      amount: r2(amount - (done.tax.get(name) ?? 0)),
    })),
    final: true,
  }, all.taxIncluded === null ? null : r2(all.taxIncluded - (done.taxIncluded ?? 0)));
}

/** Units of each line earlier by-item splits paid. */
function paidQuantities(prior: readonly SplitShare[]): Map<string, number> {
  const paid = new Map<string, number>();
  for (const s of prior) {
    for (const l of s.lines ?? [])
      paid.set(l.lineId, (paid.get(l.lineId) ?? 0) + l.quantity);
  }
  return paid;
}

/** Where the order's split stands (no request needed). */
export function splitState(
  order: SplitOrderInput,
  priorPayments: readonly SplitPriorPayment[],
): SplitState {
  const prior = priorPayments.flatMap((p) => (p.split ? [p.split] : []));
  const paid = paidQuantities(prior);
  return {
    mode: prior[0]?.mode ?? null,
    parts: prior[0]?.mode === "equal" ? (prior[0].parts ?? null) : null,
    paid: prior.length,
    blocked: priorPayments.some((p) => !p.split),
    lines: liveLines(order).map((l) => ({
      lineId: l.id,
      name: l.name,
      quantity: l.quantity,
      paidQuantity: Math.min(l.quantity, paid.get(l.id) ?? 0),
      unitAmount: r2(num(l.totalPrice) / l.quantity),
    })),
  };
}

/**
 * The share the next split payment covers, or why it can't be taken. Pure:
 * the API runs it on the locked order with the order's received payments.
 */
export function computeSplitShare(
  order: SplitOrderInput,
  priorPayments: readonly SplitPriorPayment[],
  request: SplitRequest,
): SplitOutcome {
  if (priorPayments.some((p) => !p.split))
    return { ok: false, code: "SPLIT_NOT_AVAILABLE" };
  const prior = priorPayments.map((p) => p.split!);
  if (prior.some((s) => s.mode !== request.mode))
    return { ok: false, code: "SPLIT_MODE_MISMATCH" };
  const balance = r2(num(order.balanceDue));
  if (balance <= 0) return { ok: false, code: "SPLIT_ALREADY_PAID" };

  const outcome =
    request.mode === "equal"
      ? equalShare(order, prior, request.parts)
      : itemShare(order, prior, request.lines);
  if (!outcome.ok) return outcome;
  const { share } = outcome;
  // The completing split must meet the balance exactly; any other split must
  // fit inside it (a refund or an edited bill can break either).
  if (
    share.final
      ? Math.abs(share.total - balance) > 0.005
      : share.total > balance + 0.005
  ) {
    return { ok: false, code: "SPLIT_BALANCE_MISMATCH" };
  }
  if (!(share.total > 0)) return { ok: false, code: "SPLIT_BALANCE_MISMATCH" };
  return outcome;
}

function equalShare(
  order: SplitOrderInput,
  prior: readonly SplitShare[],
  parts: number,
): SplitOutcome {
  if (!Number.isInteger(parts) || parts < 2 || parts > MAX_SPLIT_PARTS) {
    return { ok: false, code: "SPLIT_MODE_MISMATCH" };
  }
  if (prior.some((s) => s.parts !== parts))
    return { ok: false, code: "SPLIT_MODE_MISMATCH" };
  if (prior.length >= parts) return { ok: false, code: "SPLIT_ALREADY_PAID" };
  const part = prior.length + 1;
  const head = { mode: "equal" as const, part, parts };
  if (part === parts)
    return { ok: true, share: remainderShare(order, prior, head) };
  const all = orderTotals(order);
  const each = (v: number) => r2(v / parts);
  return {
    ok: true,
    share: build({
      ...head,
      subtotal: each(all.subtotal),
      discount: each(all.discount),
      serviceCharge: each(all.serviceCharge),
      deliveryFee: each(all.deliveryFee),
      taxLines: [...all.tax].map(([name, amount]) => ({
        name,
        amount: each(amount),
      })),
      final: false,
    }, all.taxIncluded === null ? null : each(all.taxIncluded)),
  };
}

function itemShare(
  order: SplitOrderInput,
  prior: readonly SplitShare[],
  picks: readonly { lineId: string; quantity: number }[],
): SplitOutcome {
  const lines = liveLines(order);
  if (picks.length === 0) return { ok: false, code: "SPLIT_LINES_INVALID" };
  const paid = paidQuantities(prior);
  const want = new Map<string, number>();
  for (const p of picks) {
    if (!Number.isInteger(p.quantity) || p.quantity < 1) {
      return { ok: false, code: "SPLIT_LINES_INVALID" };
    }
    want.set(p.lineId, (want.get(p.lineId) ?? 0) + p.quantity);
  }
  for (const [id, q] of want) {
    const line = lines.find((l) => l.id === id);
    if (!line || q > line.quantity - (paid.get(id) ?? 0)) {
      return { ok: false, code: "SPLIT_LINES_INVALID" };
    }
  }
  const remaining = lines.filter((l) => l.quantity - (paid.get(l.id) ?? 0) > 0);
  if (remaining.length === 0) return { ok: false, code: "SPLIT_ALREADY_PAID" };

  const shareLines: SplitShareLine[] = lines
    .filter((l) => want.has(l.id))
    .map((l) => {
      const q = want.get(l.id)!;
      return {
        lineId: l.id,
        name: l.name,
        quantity: q,
        amount: r2((num(l.totalPrice) * q) / l.quantity),
      };
    });
  const head = {
    mode: "items" as const,
    part: prior.length + 1,
    lines: shareLines,
  };
  const final = remaining.every(
    (l) => l.quantity - (paid.get(l.id) ?? 0) === (want.get(l.id) ?? 0),
  );
  if (final) return { ok: true, share: remainderShare(order, prior, head) };

  // Each line's discount and service charge, allocated as the pricing did.
  const all = orderTotals(order);
  const amounts = lines.map((l) => r2(Math.max(0, num(l.totalPrice))));
  const discountShares = allocateExact(all.discount, amounts);
  const chargeShares = allocateExact(all.serviceCharge, amounts);
  const taxItems = new Map(
    (order.pricing.taxBreakdown?.items ?? []).map(
      (i) => [i.itemId, i.components] as const,
    ),
  );
  // TAX-2: lines whose price included their tax.
  const inclusiveItems = new Set(
    (order.pricing.taxBreakdown?.items ?? [])
      .filter((i) => i.taxInclusive === true)
      .map((i) => i.itemId),
  );
  // Tax added on top, per component (the exclusive lines and the fee); the
  // share's included tax is the rest, so an inclusive line costs its price.
  const addedTax = new Map<string, number>();
  const subtotalAll = all.subtotal;
  let subtotal = 0;
  let discount = 0;
  let serviceCharge = 0;
  const tax = new Map<string, number>([...all.tax].map(([n]) => [n, 0]));
  const taxableAll = r2(subtotalAll - all.discount + all.serviceCharge);
  let taxable = 0;
  lines.forEach((l, i) => {
    const q = want.get(l.id);
    if (!q) return;
    const f = q / l.quantity;
    subtotal += num(l.totalPrice) * f;
    discount += discountShares[i]! * f;
    serviceCharge += chargeShares[i]! * f;
    taxable += (amounts[i]! - discountShares[i]! + chargeShares[i]!) * f;
    const comps = taxItems.get(l.id);
    if (comps) {
      // Per line, per component (CGST and SGST each on their own).
      for (const c of comps) {
        tax.set(c.name, (tax.get(c.name) ?? 0) + num(c.amount) * f);
        if (!inclusiveItems.has(l.id))
          addedTax.set(c.name, (addedTax.get(c.name) ?? 0) + num(c.amount) * f);
      }
    }
  });
  if (taxItems.size === 0 && taxableAll > 0) {
    // Flat tax (or a bill priced before per-line tax): pro-rata to taxable value.
    for (const [name, amount] of all.tax)
      tax.set(name, (amount * taxable) / taxableAll);
  }
  const fraction = subtotalAll > 0 ? subtotal / subtotalAll : 0;
  // CX5: the delivery fee's GST travels with the fee (same fraction).
  const feeComps = taxItems.get(DELIVERY_FEE_TAX_LINE_ID);
  if (feeComps) {
    for (const c of feeComps) {
      tax.set(c.name, (tax.get(c.name) ?? 0) + num(c.amount) * fraction);
      addedTax.set(
        c.name,
        (addedTax.get(c.name) ?? 0) + num(c.amount) * fraction,
      );
    }
  }
  const taxLines = [...tax].map(([name, amount]) => ({
    name,
    amount: r2(amount),
  }));
  const taxIncluded =
    all.taxIncluded === null
      ? null
      : r2(
          taxLines.reduce((s, t) => s + t.amount, 0) -
            [...addedTax.values()].reduce((s, v) => s + r2(v), 0),
        );
  return {
    ok: true,
    share: build({
      ...head,
      subtotal: r2(subtotal),
      discount: r2(discount),
      serviceCharge: r2(serviceCharge),
      deliveryFee: r2(all.deliveryFee * fraction),
      taxLines,
      final: false,
    }, taxIncluded),
  };
}

/** `payments.receipt.split` read leniently: a share or null. */
export function storedSplitOf(receipt: unknown): SplitShare | null {
  const s = (receipt as { split?: unknown } | null | undefined)?.split;
  if (!s || typeof s !== "object") return null;
  const v = s as Record<string, unknown>;
  if (!(SPLIT_MODES as readonly unknown[]).includes(v.mode)) return null;
  if (typeof v.part !== "number" || !Array.isArray(v.taxLines)) return null;
  return s as SplitShare;
}
