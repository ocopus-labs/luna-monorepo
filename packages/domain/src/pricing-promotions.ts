/**
 * RX-21 (retail-erp-plan §6 lane T, retail-plan R11): automatic schemes.
 *
 * A scheme is a **price rule** the business sets up once (Settings ›
 * Promotions, or the brand's HQ for every outlet on the brand catalog), not a
 * discount a person gives. The till, the offline reducer, the LAN hub and the
 * server all apply it with this one pure resolver, so the device shows what
 * the server will charge.
 *
 * Kinds
 *   - `percent_off`  % off the matching lines (`value` = percent, ≤ 100);
 *   - `amount_off`   ₹ off each matching unit (`value`), never below 0;
 *   - `buy_x_get_y`  buy `buyQty`, get `getQty` at `getPercent` % off (100 =
 *                    free). Matching units are sorted dearest first and
 *                    taken in sets of `buyQty + getQty`; the cheapest
 *                    `getQty` of each set are the "free" ones;
 *   - `n_for_price`  `bundleQty` matching units for `bundlePrice` (3 for
 *                    ₹999), dearest first, sets of `bundleQty`;
 *   - `bill_tier`    the bill's value reaches a tier (`tiers[]`: ₹5,000 →
 *                    10 %, ₹10,000 → ₹1,500 off); the highest tier reached
 *                    applies.
 * Item kinds match lines by category, item (a clothing style is an item;
 * CAT-9) or variant (`target`); no target = every line. A bill tier may be
 * limited the same way; its threshold is tested on the value of the lines it
 * covers.
 *
 * Where a scheme sits in the price (the order of operations, see
 * `priceOrder`):
 *
 *   gross line (unit price + options) × qty
 *   − schemes (item schemes, then one bill tier)      ← price rules
 *   − the line's own discount (RX-20), on what's left  ← staff discretion
 *   − the order discount / coupon, points             ← on the net subtotal
 *   + service charge, then tax on each line's taxable value
 *
 * so the GST is on the value after the scheme (TAX-1: the apparel slab is
 * tested on the per-unit value after it; TAX-2: an MRP line is
 * back-calculated from it).
 *
 * Deterministic best-for-customer resolution (no stacking unless a scheme
 * says so):
 *   1. Non-stackable item schemes, largest saving first: each is worked out
 *      on the lines no scheme has taken yet; the one saving the most takes
 *      its lines (a tie goes to the higher `priority`, then the smaller id);
 *      repeat with what is left. A line carries at most one of them.
 *   2. Stackable item schemes (`stackable: true`), by `priority` then id,
 *      each on what is left of every line it matches (after step 1).
 *   3. One bill tier: the one saving the most. A non-stackable tier covers
 *      only the lines without an item scheme; a stackable one covers every
 *      line it matches, on what is left of it.
 *
 * Allocation: a set's saving (BxGy, N for ₹X) is shared by every unit of
 * the set pro rata to its price, never put on the "free" unit alone (CBIC
 * circular 92/11/2019-GST: buy-one-get-one is not a free supply; the price
 * paid is the value of both). A bill tier is shared by its lines pro rata.
 * Every split is exact to the paisa (the residual goes on the largest
 * share). A return therefore gives back each unit's own share of what was
 * paid: returning the "free" shirt refunds its share, returning the paid one
 * refunds the rest; both together refund exactly the bill.
 *
 * STAFF caps: schemes are price rules, not staff discounts. They are never
 * counted against the STAFF 20 % cap or the manager approval; the cap judges
 * the line and order discounts on the value **after** schemes
 * (`billDiscountForApproval`).
 *
 * Coupons: a coupon (and its minimum) is on the subtotal after schemes and
 * line discounts; schemes and coupons combine.
 *
 * Pure; no clock, no Intl (QuickJS on the hub has none): validity windows
 * take the business's UTC offset at the instant (`promotionActiveAt`).
 */

const round2 = (n: number): number => Math.round(n * 100) / 100;

export const PROMOTION_KINDS = [
  'percent_off',
  'amount_off',
  'buy_x_get_y',
  'n_for_price',
  'bill_tier',
] as const;
export type PromotionKind = (typeof PROMOTION_KINDS)[number];

/** Where a scheme comes from: the outlet's own, or its brand's (HQ). */
export const PROMOTION_SCOPES = ['outlet', 'brand'] as const;
export type PromotionScope = (typeof PROMOTION_SCOPES)[number];

/** What an item scheme (or a limited bill tier) matches. Empty = every line. */
export interface PromotionTarget {
  categoryIds?: readonly string[] | null;
  /** Items (a clothing style is an item with variants, CAT-9). */
  menuItemIds?: readonly string[] | null;
  variantIds?: readonly string[] | null;
}

/** One tier of a bill-value scheme. */
export interface PromotionTier {
  /** The bill value (of the lines covered, after item schemes) from which it applies. */
  minSubtotal: number;
  type: 'percentage' | 'fixed';
  value: number;
}

/**
 * When a scheme runs, in the business's own time zone. Every field is
 * optional: no dates = always, no days = every day, no times = all day.
 */
export interface PromotionWindow {
  /** `YYYY-MM-DD`, inclusive. */
  startsOn?: string | null;
  /** `YYYY-MM-DD`, inclusive. */
  endsOn?: string | null;
  /** Days of the week it runs, 0 = Sunday … 6 = Saturday. */
  days?: readonly number[] | null;
  /** `HH:MM`, inclusive. */
  fromTime?: string | null;
  /** `HH:MM`, exclusive; before `fromTime` = runs past midnight. */
  toTime?: string | null;
}

/** A scheme as pricing reads it (the price book kit, an order's snapshot). */
export interface PromotionRule {
  id: string;
  name: string;
  kind: PromotionKind;
  target?: PromotionTarget | null;
  /** `percent_off`: percent; `amount_off`: amount off each unit. */
  value?: number | null;
  /** `buy_x_get_y`. */
  buyQty?: number | null;
  getQty?: number | null;
  /** `buy_x_get_y`: percent off the "get" units (100 = free). */
  getPercent?: number | null;
  /** `n_for_price`. */
  bundleQty?: number | null;
  bundlePrice?: number | null;
  /** `bill_tier`. */
  tiers?: readonly PromotionTier[] | null;
  /** Combines with other schemes (see the module comment). */
  stackable?: boolean | null;
  /** Higher first on a tie. */
  priority?: number | null;
}

/** A scheme with its window, as the kit carries it to a device. */
export interface ScheduledPromotionRule extends PromotionRule, PromotionWindow {}

/** A scheme an order applied, as its pricing stores it: the rule and what it took off. */
export interface AppliedPromotion extends PromotionRule {
  amount: number;
}

/** One scheme's share of one line. */
export interface LinePromotionShare {
  id: string;
  name: string;
  amount: number;
}

/** What schemes took off one line. */
export interface LinePromotion {
  /** The scheme that took the most off the line (the one the till shows). */
  promotionId: string;
  /** Σ shares, to the paisa. */
  amount: number;
  shares: LinePromotionShare[];
}

/** A line as the resolver reads it. */
export interface PromotionLine {
  id: string;
  /** The gross line (unit price + options) × quantity. */
  amount: number;
  quantity?: number;
  menuItemId?: string;
  categoryId?: string;
  variantId?: string;
  /** RX-70: never matched by any scheme, untargeted ones included. */
  noSchemes?: boolean;
}

export interface PromotionResolution {
  /** Per input line (same order), what schemes took off it; undefined = none. */
  lines: (LinePromotion | undefined)[];
  /** The schemes that took something off, in the order they applied. */
  applied: AppliedPromotion[];
  /** Σ everything taken off. */
  total: number;
}

const finite = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

const list = (v: readonly string[] | null | undefined): readonly string[] =>
  Array.isArray(v) ? v : [];

/** Whether a scheme's target covers a line. */
export function promotionMatches(
  target: PromotionTarget | null | undefined,
  line: Pick<PromotionLine, 'menuItemId' | 'categoryId' | 'variantId' | 'noSchemes'>,
): boolean {
  if (line.noSchemes) return false;
  const cats = list(target?.categoryIds);
  const items = list(target?.menuItemIds);
  const variants = list(target?.variantIds);
  if (cats.length === 0 && items.length === 0 && variants.length === 0) return true;
  return (
    (!!line.categoryId && cats.includes(line.categoryId)) ||
    (!!line.menuItemId && items.includes(line.menuItemId)) ||
    (!!line.variantId && variants.includes(line.variantId))
  );
}

/**
 * Split `total` over `raw` (unrounded shares summing to ~`total`), each to
 * the paisa, the residual on the largest share (the first on a tie).
 */
function exactShares(total: number, raw: readonly number[]): number[] {
  const shares = raw.map((r) => round2(r));
  const drift = round2(total - shares.reduce((s, v) => s + v, 0));
  if (drift !== 0 && shares.length > 0) {
    let at = 0;
    for (let i = 1; i < raw.length; i += 1) if (raw[i]! > raw[at]!) at = i;
    shares[at] = round2(shares[at]! + drift);
  }
  return shares;
}

/** A line's units for the set-based kinds (whole units only). */
function unitsOf(base: readonly number[], lines: readonly PromotionLine[], eligible: readonly boolean[]) {
  const units: { line: number; price: number }[] = [];
  lines.forEach((l, i) => {
    if (!eligible[i]) return;
    const q = Number(l.quantity ?? 1);
    if (!Number.isInteger(q) || q <= 0 || q > 10_000) return;
    const price = base[i]! / q;
    if (!(price > 0)) return;
    for (let u = 0; u < q; u += 1) units.push({ line: i, price });
  });
  // Dearest first; a tie keeps the cart's order (stable sort).
  return units.sort((a, b) => b.price - a.price || a.line - b.line);
}

/**
 * What one scheme takes off each line, on `base` (what is left of each
 * line), for the lines `open` allows. Exact to the paisa; never more than a
 * line's base.
 */
function evaluate(rule: PromotionRule, lines: readonly PromotionLine[], base: readonly number[], open: readonly boolean[]): number[] {
  const zero = lines.map(() => 0);
  const eligible = lines.map((l, i) => open[i]! && base[i]! > 0 && promotionMatches(rule.target, l));
  if (!eligible.some(Boolean)) return zero;
  const value = finite(rule.value) ?? 0;
  switch (rule.kind) {
    case 'percent_off': {
      const pct = Math.min(100, Math.max(0, value));
      return lines.map((_, i) => (eligible[i] ? round2((base[i]! * pct) / 100) : 0));
    }
    case 'amount_off': {
      const off = Math.max(0, value);
      return lines.map((l, i) => {
        if (!eligible[i]) return 0;
        const q = Math.max(0, Number(l.quantity ?? 1) || 0);
        return round2(Math.min(base[i]!, off * q));
      });
    }
    case 'buy_x_get_y':
    case 'n_for_price': {
      const bxgy = rule.kind === 'buy_x_get_y';
      const buy = Math.floor(finite(rule.buyQty) ?? 0);
      const get = Math.floor(finite(rule.getQty) ?? 0);
      const pct = Math.min(100, Math.max(0, finite(rule.getPercent) ?? 100));
      const n = Math.floor(finite(rule.bundleQty) ?? 0);
      const price = Math.max(0, finite(rule.bundlePrice) ?? 0);
      const size = bxgy ? buy + get : n;
      if (bxgy ? buy < 1 || get < 1 || pct <= 0 : n < 1) return zero;
      const units = unitsOf(base, lines, eligible);
      const raw = lines.map(() => 0);
      let total = 0;
      for (let at = 0; at + size <= units.length; at += size) {
        const set = units.slice(at, at + size);
        const setValue = set.reduce((s, u) => s + u.price, 0);
        const saving = bxgy
          ? set.slice(size - get).reduce((s, u) => s + (u.price * pct) / 100, 0)
          : Math.max(0, setValue - price);
        if (!(saving > 0) || !(setValue > 0)) continue;
        total += saving;
        for (const u of set) raw[u.line] = raw[u.line]! + (saving * u.price) / setValue;
      }
      if (!(total > 0)) return zero;
      const shares = exactShares(round2(total), raw);
      return shares.map((s, i) => round2(Math.min(Math.max(0, s), base[i]!)));
    }
    case 'bill_tier': {
      const covered = round2(lines.reduce((s, _, i) => s + (eligible[i] ? base[i]! : 0), 0));
      const tier = [...(rule.tiers ?? [])]
        .filter((t) => (finite(t.minSubtotal) ?? Infinity) <= covered + 1e-9)
        .sort((a, b) => Number(b.minSubtotal) - Number(a.minSubtotal))[0];
      if (!tier || !(covered > 0)) return zero;
      const v = Math.max(0, finite(tier.value) ?? 0);
      const off = round2(Math.min(covered, tier.type === 'percentage' ? (covered * Math.min(100, v)) / 100 : v));
      if (!(off > 0)) return zero;
      const raw = lines.map((_, i) => (eligible[i] ? (off * base[i]!) / covered : 0));
      return exactShares(off, raw).map((s, i) => round2(Math.min(Math.max(0, s), base[i]!)));
    }
    default:
      return zero;
  }
}

const sum = (xs: readonly number[]) => round2(xs.reduce((s, x) => s + x, 0));

/** Larger saving first, then higher priority, then the smaller id. */
function better(a: { rule: PromotionRule; total: number }, b: { rule: PromotionRule; total: number }): boolean {
  if (Math.abs(a.total - b.total) > 0.001) return a.total > b.total;
  const pa = finite(a.rule.priority) ?? 0;
  const pb = finite(b.rule.priority) ?? 0;
  if (pa !== pb) return pa > pb;
  return a.rule.id < b.rule.id;
}

/** The rule as an order's pricing keeps it (no window: it applied already). */
export function promotionSnapshot(rule: PromotionRule): PromotionRule {
  const out: PromotionRule = { id: rule.id, name: rule.name, kind: rule.kind };
  if (rule.target) {
    const t: PromotionTarget = {};
    if (list(rule.target.categoryIds).length) t.categoryIds = [...list(rule.target.categoryIds)];
    if (list(rule.target.menuItemIds).length) t.menuItemIds = [...list(rule.target.menuItemIds)];
    if (list(rule.target.variantIds).length) t.variantIds = [...list(rule.target.variantIds)];
    if (Object.keys(t).length) out.target = t;
  }
  for (const k of ['value', 'buyQty', 'getQty', 'getPercent', 'bundleQty', 'bundlePrice', 'priority'] as const) {
    const v = finite(rule[k]);
    if (v !== undefined) out[k] = v;
  }
  if (rule.kind === 'bill_tier' && rule.tiers?.length) {
    out.tiers = rule.tiers.map((t) => ({
      minSubtotal: finite(t.minSubtotal) ?? 0,
      type: t.type === 'fixed' ? 'fixed' : 'percentage',
      value: finite(t.value) ?? 0,
    }));
  }
  if (rule.stackable === true) out.stackable = true;
  return out;
}

/**
 * Apply `rules` to `lines` (see the module comment for the precedence).
 * Unknown kinds and rules without a usable figure take nothing off. The same
 * input always gives the same output.
 */
export function resolvePromotions(
  lines: readonly PromotionLine[],
  rules: readonly PromotionRule[] | null | undefined,
): PromotionResolution {
  const n = lines.length;
  const none: PromotionResolution = { lines: lines.map(() => undefined), applied: [], total: 0 };
  const usable = (rules ?? []).filter(
    (r) => r && typeof r.id === 'string' && (PROMOTION_KINDS as readonly string[]).includes(r.kind),
  );
  if (n === 0 || usable.length === 0) return none;
  const gross = lines.map((l) => round2(Math.max(0, Number(l.amount) || 0)));
  const left = [...gross];
  const shares: LinePromotionShare[][] = lines.map(() => []);
  const taken = lines.map(() => false);
  const applied: AppliedPromotion[] = [];
  const take = (rule: PromotionRule, off: readonly number[], claim: boolean) => {
    const total = sum(off);
    if (!(total > 0)) return;
    off.forEach((a, i) => {
      if (!(a > 0)) return;
      left[i] = round2(left[i]! - a);
      shares[i]!.push({ id: rule.id, name: rule.name, amount: a });
      if (claim) taken[i] = true;
    });
    applied.push({ ...promotionSnapshot(rule), amount: total });
  };

  const items = usable.filter((r) => r.kind !== 'bill_tier');
  // 1. Exclusive item schemes, largest saving first.
  let pool = items.filter((r) => r.stackable !== true);
  while (pool.length > 0) {
    const open = taken.map((t) => !t);
    let best: { rule: PromotionRule; off: number[]; total: number } | null = null;
    for (const rule of pool) {
      const off = evaluate(rule, lines, left, open);
      const cand = { rule, off, total: sum(off) };
      if (cand.total > 0 && (!best || better(cand, best))) best = cand;
    }
    if (!best) break;
    take(best.rule, best.off, true);
    pool = pool.filter((r) => r !== best!.rule);
  }
  // 2. Stackable item schemes, by priority then id, on what is left.
  const stack = items
    .filter((r) => r.stackable === true)
    .sort((a, b) => (finite(b.priority) ?? 0) - (finite(a.priority) ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const rule of stack) take(rule, evaluate(rule, lines, left, lines.map(() => true)), false);
  // 3. One bill tier, the largest saving.
  let tier: { rule: PromotionRule; off: number[]; total: number } | null = null;
  for (const rule of usable.filter((r) => r.kind === 'bill_tier')) {
    const open = rule.stackable === true ? lines.map(() => true) : shares.map((s) => s.length === 0);
    const off = evaluate(rule, lines, left, open);
    const cand = { rule, off, total: sum(off) };
    if (cand.total > 0 && (!tier || better(cand, tier))) tier = cand;
  }
  if (tier) take(tier.rule, tier.off, false);

  if (applied.length === 0) return none;
  const out = shares.map((s): LinePromotion | undefined => {
    if (s.length === 0) return undefined;
    let top = s[0]!;
    for (const x of s) if (x.amount > top.amount + 0.001) top = x;
    return { promotionId: top.id, amount: sum(s.map((x) => x.amount)), shares: s };
  });
  return { lines: out, applied, total: sum(applied.map((a) => a.amount)) };
}

// ── "Add N more to get …" (RX-22) ──────────────────────────────────────

/**
 * A nudge the till shows under the bill: one more step a scheme is waiting
 * for. Advisory only (never money): the price is still whatever
 * `resolvePromotions` gives once the line is added.
 *   - `buy_x_get_y`: add `addQty` more matching units and `getQty` of the
 *     set come at `getPercent` % off (100 = free);
 *   - `n_for_price`: add `addQty` more and the set is `bundleQty` for
 *     `bundlePrice`;
 *   - `bill_tier`: add `addAmount` more (of the lines the tier covers) and
 *     `tier` applies.
 */
export interface PromotionHint {
  promotionId: string;
  name: string;
  kind: 'buy_x_get_y' | 'n_for_price' | 'bill_tier';
  addQty?: number;
  addAmount?: number;
  getQty?: number;
  getPercent?: number;
  bundleQty?: number;
  bundlePrice?: number;
  tier?: PromotionTier;
}

/**
 * The hints for a bill (RX-22), worked out from the same lines and rules
 * `resolvePromotions` prices, after its precedence:
 *   - a set scheme (BxGy, N for ₹X) counts the whole matching units no other
 *     exclusive scheme has taken (a stackable one counts every matching
 *     unit). When some units are left over from its last full set, it asks
 *     for the rest of the set (an N for ₹X only when the set would cost less
 *     than those units at their price);
 *   - a bill tier asks for the next tier above what its lines come to after
 *     the item schemes, when that tier would save more than the tier the
 *     bill already gets.
 * Set hints first (fewest units to add), then tiers (least to add), then by
 * id. Pure and deterministic: the server's quote, the offline till and the
 * hub's order give the same hints for the same bill.
 */
export function promotionHints(
  lines: readonly PromotionLine[],
  rules: readonly PromotionRule[] | null | undefined,
): PromotionHint[] {
  const usable = (rules ?? []).filter(
    (r) => r && typeof r.id === 'string' && (PROMOTION_KINDS as readonly string[]).includes(r.kind),
  );
  if (lines.length === 0 || usable.length === 0) return [];
  const resolved = resolvePromotions(lines, usable);
  const gross = lines.map((l) => round2(Math.max(0, Number(l.amount) || 0)));
  const exclusive = new Set(usable.filter((r) => r.kind !== 'bill_tier' && r.stackable !== true).map((r) => r.id));
  const tierIds = new Set(usable.filter((r) => r.kind === 'bill_tier').map((r) => r.id));
  const sharesOf = (i: number) => resolved.lines[i]?.shares ?? [];
  const sets: PromotionHint[] = [];
  const tiers: PromotionHint[] = [];

  for (const rule of usable) {
    if (rule.kind === 'buy_x_get_y' || rule.kind === 'n_for_price') {
      const bxgy = rule.kind === 'buy_x_get_y';
      const buy = Math.floor(finite(rule.buyQty) ?? 0);
      const get = Math.floor(finite(rule.getQty) ?? 0);
      const pct = Math.min(100, Math.max(0, finite(rule.getPercent) ?? 100));
      const n = Math.floor(finite(rule.bundleQty) ?? 0);
      const price = Math.max(0, finite(rule.bundlePrice) ?? 0);
      const size = bxgy ? buy + get : n;
      if (bxgy ? buy < 1 || get < 1 || pct <= 0 : n < 2) continue;
      const open = lines.map(
        (l, i) =>
          gross[i]! > 0 &&
          promotionMatches(rule.target, l) &&
          (rule.stackable === true || !sharesOf(i).some((s) => s.id !== rule.id && exclusive.has(s.id))),
      );
      const units = unitsOf(gross, lines, open);
      const left = units.length % size;
      if (units.length === 0 || left === 0) continue;
      const addQty = size - left;
      if (!bxgy) {
        // The units left over are the cheapest (sets go dearest first).
        const rest = units.slice(units.length - left);
        const avg = rest.reduce((s, u) => s + u.price, 0) / rest.length;
        if (!(avg * size > price + 0.001)) continue;
        sets.push({ promotionId: rule.id, name: rule.name, kind: rule.kind, addQty, bundleQty: n, bundlePrice: price });
      } else {
        sets.push({ promotionId: rule.id, name: rule.name, kind: rule.kind, addQty, getQty: get, getPercent: pct });
      }
    } else if (rule.kind === 'bill_tier') {
      const covered = round2(
        lines.reduce((s, l, i) => {
          if (!(gross[i]! > 0) || !promotionMatches(rule.target, l)) return s;
          const items = sharesOf(i).filter((x) => !tierIds.has(x.id));
          if (rule.stackable !== true && items.length > 0) return s;
          return s + gross[i]! - items.reduce((a, x) => a + x.amount, 0);
        }, 0),
      );
      if (!(covered > 0)) continue;
      const next = [...(rule.tiers ?? [])]
        .filter((t) => (finite(t.minSubtotal) ?? 0) > covered + 1e-9 && (finite(t.value) ?? 0) > 0)
        .sort((a, b) => Number(a.minSubtotal) - Number(b.minSubtotal))[0];
      if (!next) continue;
      const min = finite(next.minSubtotal)!;
      const v = finite(next.value)!;
      const saving = next.type === 'fixed' ? Math.min(min, v) : (min * Math.min(100, v)) / 100;
      const now = resolved.applied.filter((a) => a.kind === 'bill_tier').reduce((s, a) => s + a.amount, 0);
      if (!(saving > now + 0.001)) continue;
      tiers.push({
        promotionId: rule.id,
        name: rule.name,
        kind: 'bill_tier',
        addAmount: round2(min - covered),
        tier: { minSubtotal: min, type: next.type === 'fixed' ? 'fixed' : 'percentage', value: v },
      });
    }
  }
  const byId = (a: PromotionHint, b: PromotionHint) => (a.promotionId < b.promotionId ? -1 : a.promotionId > b.promotionId ? 1 : 0);
  sets.sort((a, b) => a.addQty! - b.addQty! || byId(a, b));
  tiers.sort((a, b) => a.addAmount! - b.addAmount! || byId(a, b));
  return [...sets, ...tiers];
}

// ── Validity windows ────────────────────────────────────────────────────

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

const minutesOf = (t: string): number => {
  const m = TIME.exec(t)!;
  return Number(m[1]) * 60 + Number(m[2]);
};

/**
 * Whether a scheme runs at `at`, read in the business's time zone
 * (`utcOffsetMinutes` at that instant: IST is 330). The server works the
 * offset out from the business's zone; a device and the hub use the kit's.
 */
export function promotionActiveAt(
  window: PromotionWindow,
  at: string | Date,
  utcOffsetMinutes: number,
): boolean {
  const ms = (at instanceof Date ? at : new Date(at)).getTime();
  if (!Number.isFinite(ms)) return false;
  const local = new Date(ms + (Number(utcOffsetMinutes) || 0) * 60_000);
  const date = local.toISOString().slice(0, 10);
  if (window.startsOn && DATE.test(window.startsOn) && date < window.startsOn) return false;
  if (window.endsOn && DATE.test(window.endsOn) && date > window.endsOn) return false;
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  const from = window.fromTime && TIME.test(window.fromTime) ? minutesOf(window.fromTime) : null;
  const to = window.toTime && TIME.test(window.toTime) ? minutesOf(window.toTime) : null;
  // Past midnight (22:00–02:00): the early hours belong to the day before.
  let day = local.getUTCDay();
  if (from !== null && to !== null && to < from && minutes < to) day = (day + 6) % 7;
  if (window.days && window.days.length > 0 && !window.days.includes(day)) return false;
  if (from === null && to === null) return true;
  if (from !== null && to !== null) {
    if (from === to) return true;
    return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
  }
  return from !== null ? minutes >= from : minutes < to!;
}

/** The schemes of `rules` running at `at` (business offset), as pricing rules. */
export function activePromotions(
  rules: readonly ScheduledPromotionRule[] | null | undefined,
  at: string | Date,
  utcOffsetMinutes: number,
): PromotionRule[] {
  return (rules ?? []).filter((r) => promotionActiveAt(r, at, utcOffsetMinutes)).map(promotionSnapshot);
}

// ── Validation (the API refuses these with 400 PROMOTION_INVALID) ───────

/**
 * Why a scheme can't be saved, or null. `field` names what to fix. Pure, so
 * the editor can show the same answer before it sends.
 */
export function promotionRuleProblem(
  rule: Partial<ScheduledPromotionRule>,
): { field: string; reason: string } | null {
  if (!rule.name || typeof rule.name !== 'string' || rule.name.trim() === '') return { field: 'name', reason: 'required' };
  if (!rule.kind || !(PROMOTION_KINDS as readonly string[]).includes(rule.kind)) return { field: 'kind', reason: 'unknown' };
  const pos = (v: unknown) => (finite(v) ?? 0) > 0;
  const int = (v: unknown) => Number.isInteger(finite(v)) && (finite(v) ?? 0) >= 1;
  switch (rule.kind) {
    case 'percent_off':
      if (!pos(rule.value) || (finite(rule.value) ?? 0) > 100) return { field: 'value', reason: 'percent_range' };
      break;
    case 'amount_off':
      if (!pos(rule.value)) return { field: 'value', reason: 'positive' };
      break;
    case 'buy_x_get_y':
      if (!int(rule.buyQty) || (finite(rule.buyQty) ?? 0) > 100) return { field: 'buyQty', reason: 'whole_number' };
      if (!int(rule.getQty) || (finite(rule.getQty) ?? 0) > 100) return { field: 'getQty', reason: 'whole_number' };
      if (rule.getPercent !== undefined && rule.getPercent !== null && (!pos(rule.getPercent) || (finite(rule.getPercent) ?? 0) > 100)) {
        return { field: 'getPercent', reason: 'percent_range' };
      }
      break;
    case 'n_for_price':
      if (!int(rule.bundleQty) || (finite(rule.bundleQty) ?? 0) < 2 || (finite(rule.bundleQty) ?? 0) > 100) {
        return { field: 'bundleQty', reason: 'at_least_two' };
      }
      if (!pos(rule.bundlePrice)) return { field: 'bundlePrice', reason: 'positive' };
      break;
    case 'bill_tier': {
      const tiers = rule.tiers ?? [];
      if (tiers.length === 0 || tiers.length > 10) return { field: 'tiers', reason: 'one_to_ten' };
      const mins = new Set<number>();
      for (const t of tiers) {
        if (!pos(t.minSubtotal)) return { field: 'tiers', reason: 'threshold_positive' };
        if (t.type !== 'percentage' && t.type !== 'fixed') return { field: 'tiers', reason: 'type' };
        if (!pos(t.value) || (t.type === 'percentage' && Number(t.value) > 100)) return { field: 'tiers', reason: 'value' };
        if (t.type === 'fixed' && Number(t.value) > Number(t.minSubtotal)) return { field: 'tiers', reason: 'above_threshold' };
        if (mins.has(Number(t.minSubtotal))) return { field: 'tiers', reason: 'duplicate_threshold' };
        mins.add(Number(t.minSubtotal));
      }
      break;
    }
  }
  if (rule.startsOn && !DATE.test(rule.startsOn)) return { field: 'startsOn', reason: 'date' };
  if (rule.endsOn && !DATE.test(rule.endsOn)) return { field: 'endsOn', reason: 'date' };
  if (rule.startsOn && rule.endsOn && rule.endsOn < rule.startsOn) return { field: 'endsOn', reason: 'before_start' };
  if (rule.fromTime && !TIME.test(rule.fromTime)) return { field: 'fromTime', reason: 'time' };
  if (rule.toTime && !TIME.test(rule.toTime)) return { field: 'toTime', reason: 'time' };
  if (rule.days && (rule.days.length === 0 || rule.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6))) {
    return { field: 'days', reason: 'weekday' };
  }
  const t = rule.target;
  if (t && [t.categoryIds, t.menuItemIds, t.variantIds].some((ids) => ids && (ids.length > 200 || ids.some((x) => typeof x !== 'string' || x === '')))) {
    return { field: 'target', reason: 'ids' };
  }
  return null;
}

// ── Lines that carry what schemes took off ──────────────────────────────

/** An order line's scheme fields (RX-21), as items store them. */
export interface PromotedLine {
  /** The scheme that took the most off the line. */
  promotionId?: string;
  /** Every scheme's share of the line. */
  promotions?: ReadonlyArray<{ id?: unknown; name?: unknown; amount?: unknown }> | null;
}

/** Σ what schemes took off a stored line (0 when none). */
export function linePromotionAmount(line: PromotedLine | null | undefined): number {
  const list = Array.isArray(line?.promotions) ? line!.promotions! : [];
  return round2(list.reduce((s, p) => s + Math.max(0, finite(p?.amount) ?? 0), 0));
}

/**
 * Write each line's scheme fields from a resolution (or clear them), keyed
 * by line id. Returns new line objects; lines without schemes lose the
 * fields.
 */
export function withLinePromotions<T extends { id: string } & PromotedLine>(
  items: readonly T[],
  byLine: Readonly<Record<string, LinePromotion>> | null | undefined,
): T[] {
  return items.map((item) => {
    const p = byLine?.[item.id];
    const { promotionId: _id, promotions: _p, ...rest } = item;
    if (!p) return (item.promotionId === undefined && item.promotions === undefined ? item : rest) as T;
    return { ...rest, promotionId: p.promotionId, promotions: p.shares.map((s) => ({ ...s })) } as unknown as T;
  });
}
