import type { Schema } from '@ocopus/contract';
import {
  billDiscountForApproval,
  type AggregatorChannel,
  type OrderDiscountType,
  type OrderPriority,
  type OrderType,
} from '@ocopus/domain/browser';
import { fromMinorUnits } from '../format/money';
import {
  choiceErrors,
  choiceLabels,
  unitMenuPriceMinor,
  variantOf,
  type LineChoices,
} from './choices';
import type { MenuVersion, PosItem, PosMenu, PosOption } from './model';
import { normaliseCouponCode } from './promotions';

/**
 * The till's cart (PRD 03 §5.3). Lines hold **references** (item and option
 * ids), never prices, so a stored or restored cart can't send a stale amount:
 * prices are read from the current menu at the moment the request is built.
 * Everything here is plain JSON (no `bigint`), so the cart can be persisted
 * through the storage registry as is. No customer name, phone or email is in
 * it: only `customerId` (POS-FR-14).
 */

/** The server's line limit (`CreateOrderDto.items`, `maxItems: 200`). */
export const MAX_CART_LINES = 200;
/** Per-line quantity cap, so a stuck key can't order 10 000 naans. */
export const MAX_LINE_QUANTITY = 999;

export interface CartLine extends LineChoices {
  /** Local only, never sent. */
  readonly lineId: string;
  readonly menuItemId: string;
  /** The item name when it was added, for the request's `name` and for notices. */
  readonly name: string;
  readonly quantity: number;
  /** The menu version the line was last resolved against. */
  readonly resolvedAt: MenuVersion;
  /** Set when the line can't be sent as is ("Choose again", POS-FR-11, -19). */
  readonly issue: string | null;
  /** Sold over an out-of-stock state after the cashier confirmed (inventory D5). */
  readonly stockOverride?: boolean;
  /**
   * RX-20: a discount on this line alone, before the bill's (the server
   * prices it; nothing here adds money up). Absent/null = none.
   */
  readonly discount?: CartDiscount | null;
  /** RX-20: who sold this line (a team member's user id), when not the sale's salesperson. */
  readonly soldBy?: string | null;
}

export interface CartDiscount {
  readonly type: OrderDiscountType;
  /** Decimal string as typed: `'10'` (percent) or `'50.00'` (amount). */
  readonly value: string;
  readonly reason?: string;
}

export interface PosCart {
  readonly lines: readonly CartLine[];
  readonly orderType: OrderType;
  readonly tableId: string | null;
  readonly customerId: string | null;
  readonly discount: CartDiscount | null;
  /** RX-20: the sale's salesperson (a team member's user id); absent = none. */
  readonly salesStaffId?: string | null;
  /** Kitchen priority (POS-FR-31); absent = normal. */
  readonly priority?: OrderPriority | null;
  /**
   * A coupon code for the bill (customers-brief §5.3); the server validates
   * and prices it on every quote. Never together with `discount` (D6).
   */
  readonly couponCode?: string | null;
  /**
   * Points the attached customer pays with (POS only, D5). Needs
   * `customerId`; the server prices and caps it on every quote, and spends
   * it in the create transaction.
   */
  readonly pointsToRedeem?: number | null;
  /**
   * The create attempt (POS-FR-32): minted when Place is confirmed and
   * resent unchanged on every retry until a definitive answer. While it is
   * set and `unresolved`, the cart is locked: editing it would send a
   * different body under the same key (`IDEMPOTENCY_KEY_REUSED`).
   *
   * In a round (`appendTo`) it is the round's key instead, kept the same way
   * until the server answers.
   */
  readonly attempt: CartAttempt | null;
  /**
   * A later round for an order that is already open (dine-in): the lines go
   * to `POST …/orders/:id/items` instead of creating an order. The order's
   * type and table are fixed while this is set.
   */
  readonly appendTo?: {
    readonly orderId: string;
    readonly orderNumber: string;
    readonly tableNumber: string | null;
  } | null;
  /**
   * AG-05: an order a delivery app (Swiggy, Zomato) took, keyed in here.
   * Sent as `orderSource: 'aggregator'`; the server prices it with no GST
   * (s.9(5)), records it paid to the app, and refuses a table, customer,
   * coupon or points on it. `externalOrderId` is the app's id as typed.
   */
  readonly app?: {
    readonly channel: AggregatorChannel;
    readonly externalOrderId: string;
  } | null;
}

export interface CartAttempt {
  readonly key: string;
  readonly hash: string;
  readonly unresolved: boolean;
  /**
   * The order this attempt created, once the server answered. The cart is
   * then {@link isPlaced}: it stays stored (unpaid, it survives a reload so
   * Charge can take the payment), can't be edited, and Charge resumes this
   * order instead of creating one. Never re-derived from the menu: a menu
   * change after a reload must not mint a second create key for it.
   */
  readonly orderId?: string;
  /** Its call number, for the till's notice ("Order 12 is already placed"). */
  readonly orderNumber?: string;
}

export function emptyCart(orderType: OrderType): PosCart {
  return { lines: [], orderType, tableId: null, customerId: null, discount: null, attempt: null };
}

/** Lines that would be the same order line: same item, picks and note. */
function sameLine(
  a: LineChoices & { menuItemId: string },
  b: LineChoices & { menuItemId: string },
) {
  return (
    a.menuItemId === b.menuItemId &&
    (a.variantId ?? null) === (b.variantId ?? null) &&
    a.sizeId === b.sizeId &&
    a.spiceLevelId === b.spiceLevelId &&
    a.addOnIds.join() === b.addOnIds.join() &&
    a.removals.join() === b.removals.join() &&
    a.notes.trim() === b.notes.trim() &&
    JSON.stringify(sortedGroups(a.groups)) === JSON.stringify(sortedGroups(b.groups))
  );
}

function sortedGroups(groups: LineChoices['groups']) {
  return Object.keys(groups)
    .sort()
    .filter((k) => (groups[k] ?? []).length > 0)
    .map((k) => [k, groups[k]]);
}

export type AddResult =
  | { readonly ok: true; readonly cart: PosCart; readonly lineId: string; readonly merged: boolean }
  | { readonly ok: false; readonly reason: 'unavailable' | 'invalid' | 'full' | 'locked' };

/**
 * Add a line, or bump the quantity of an identical one (POS-FR-12). An
 * unavailable item, incomplete picks or a 201st line are refused.
 */
export function addToCart(
  cart: PosCart,
  item: PosItem,
  choices: LineChoices,
  version: MenuVersion,
  newId: () => string,
  quantity = 1,
): AddResult {
  if (isLocked(cart)) return { ok: false, reason: 'locked' };
  if (!item.isAvailable) return { ok: false, reason: 'unavailable' };
  if (Object.keys(choiceErrors(item, choices)).length > 0) return { ok: false, reason: 'invalid' };
  const candidate = { ...choices, menuItemId: item.id, notes: choices.notes.trim() };
  // RX-20: a discounted line is never bumped: the next piece is its own line.
  const existing = cart.lines.find((l) => !l.issue && !l.discount && sameLine(l, candidate));
  if (existing) {
    return {
      ok: true,
      merged: true,
      lineId: existing.lineId,
      cart: withLines(
        cart,
        cart.lines.map((l) =>
          l.lineId === existing.lineId
            ? { ...l, quantity: Math.min(MAX_LINE_QUANTITY, l.quantity + quantity) }
            : l,
        ),
      ),
    };
  }
  if (cart.lines.length >= MAX_CART_LINES) return { ok: false, reason: 'full' };
  const line: CartLine = {
    ...candidate,
    lineId: newId(),
    name: item.name,
    quantity: Math.max(1, Math.min(MAX_LINE_QUANTITY, quantity)),
    resolvedAt: version,
    issue: null,
  };
  return {
    ok: true,
    merged: false,
    lineId: line.lineId,
    cart: withLines(cart, [...cart.lines, line]),
  };
}

function withLines(cart: PosCart, lines: readonly CartLine[]): PosCart {
  return { ...cart, lines, attempt: cart.attempt?.unresolved ? cart.attempt : null };
}

/** An attempt was sent and its outcome is unknown: its key must be resent as is. */
export function isUnresolved(cart: PosCart): boolean {
  return !!cart.attempt?.unresolved;
}

/** The cart already created its order (unpaid): Charge resumes it, never creates another. */
export function isPlaced(cart: PosCart): boolean {
  return !!cart.attempt && !cart.attempt.unresolved && !!cart.attempt.orderId;
}

/** No edits: an attempt is unresolved, or the cart's order already exists. */
export function isLocked(cart: PosCart): boolean {
  return isUnresolved(cart) || isPlaced(cart);
}

export function setLineQuantity(cart: PosCart, lineId: string, quantity: number): PosCart {
  if (isLocked(cart)) return cart;
  const q = Math.floor(quantity);
  if (q < 1) return removeLine(cart, lineId);
  return withLines(
    cart,
    cart.lines.map((l) =>
      l.lineId === lineId ? { ...l, quantity: Math.min(MAX_LINE_QUANTITY, q) } : l,
    ),
  );
}

export function removeLine(cart: PosCart, lineId: string): PosCart {
  if (isLocked(cart)) return cart;
  return withLines(
    cart,
    cart.lines.filter((l) => l.lineId !== lineId),
  );
}

/** Put a removed line back where it was (the 5 s undo, POS-FR-13). */
export function restoreLine(cart: PosCart, line: CartLine, index: number): PosCart {
  if (isLocked(cart) || cart.lines.some((l) => l.lineId === line.lineId)) return cart;
  const lines = [...cart.lines];
  lines.splice(Math.min(index, lines.length), 0, line);
  return withLines(cart, lines);
}

/** Replace a line's picks after editing it (a fixed "Choose again" line clears its issue). */
export function updateLineChoices(
  cart: PosCart,
  lineId: string,
  item: PosItem,
  choices: LineChoices,
  version: MenuVersion,
): PosCart {
  if (isLocked(cart)) return cart;
  return withLines(
    cart,
    cart.lines.map((l) =>
      l.lineId === lineId
        ? {
            ...l,
            ...choices,
            notes: choices.notes.trim(),
            name: item.name,
            resolvedAt: version,
            issue: null,
          }
        : l,
    ),
  );
}

/**
 * RX-20: put a discount on one line, or take it off (`null`). A zero or
 * unusable value takes it off.
 */
export function setLineDiscount(cart: PosCart, lineId: string, discount: CartDiscount | null): PosCart {
  if (isLocked(cart)) return cart;
  const usable = discount && Number(discount.value) > 0 ? discount : null;
  return withLines(
    cart,
    cart.lines.map((l) => {
      if (l.lineId !== lineId) return l;
      const { discount: _old, ...rest } = l;
      return usable ? { ...rest, discount: usable } : rest;
    }),
  );
}

/** RX-20: name who sold one line (a user id), or `null` for the sale's salesperson. */
export function setLineSoldBy(cart: PosCart, lineId: string, userId: string | null): PosCart {
  if (isLocked(cart)) return cart;
  return withLines(
    cart,
    cart.lines.map((l) => {
      if (l.lineId !== lineId) return l;
      const { soldBy: _old, ...rest } = l;
      return userId ? { ...rest, soldBy: userId } : rest;
    }),
  );
}

/** RX-20: whether any line carries its own discount. */
export function hasCartLineDiscounts(cart: PosCart): boolean {
  return cart.lines.some((l) => !!l.discount && Number(l.discount.value) > 0);
}

/**
 * RX-20: the discount the STAFF cap and a manager's approval judge, the way
 * the server does (`billDiscountForApproval`): without line discounts, the
 * bill's own discount unchanged (same object, so an approval keyed on it
 * survives); with them, one fixed discount of every line discount plus the
 * bill's, worked out on the menu's gross lines. `subtotal` is what it's a
 * share of (the gross lines). Null when nothing comes off.
 */
export function cartApprovalDiscount(
  cart: PosCart,
  menu: PosMenu | null,
  /**
   * RX-21: what schemes take off each cart line (by index, the last quote's
   * `promotionMinor`), so the figure matches the server's, which judges
   * discounts on the bill after schemes. Absent = none.
   */
  promotionMinor?: ReadonlyArray<bigint> | null,
): { discount: CartDiscount; subtotal: number } | null {
  const own = cart.discount && Number(cart.discount.value) > 0 ? cart.discount : null;
  const lines = cart.lines.map((l, i) => {
    const view = lineView(l, menu);
    const promo = menu && promotionMinor?.[i] ? toApiAmount(promotionMinor[i]!, menu.currency) : 0;
    return {
      totalPrice:
        view.menuAmountMinor === null || !menu ? 0 : toApiAmount(view.menuAmountMinor, menu.currency),
      lineDiscount: l.discount ? { type: l.discount.type, value: Number(l.discount.value) } : null,
      ...(promo > 0 && { promotions: [{ amount: promo }] }),
    };
  });
  const bill = billDiscountForApproval(
    lines,
    own ? { type: own.type, value: Number(own.value) } : null,
  );
  if (!bill) return null;
  if (!hasCartLineDiscounts(cart)) return { discount: own!, subtotal: bill.subtotal };
  return { discount: { type: 'fixed', value: bill.discount.value.toFixed(2) }, subtotal: bill.subtotal };
}

/**
 * QA-F2 (POS-3): "Set to 20%" on the over-the-limit notice. Brings the
 * cart's discounts within `capPercent` of the gross lines, the way the STAFF
 * cap judges them (`cartApprovalDiscount`), and never raises one:
 *
 *  - no line discounts: a bill discount over the cap becomes `capPercent` %
 *    (one within it is kept);
 *  - line discounts: a percentage above `capPercent` becomes `capPercent` %;
 *    an amount above that share of its line (after schemes) is lowered to
 *    it, staying an amount; one within it is kept, and an amount whose line
 *    can't be valued is left alone. Then the bill's own discount stays only
 *    if everything together still fits the cap.
 *
 * A cart already within the cap comes back unchanged. The server judges the
 * result again on the quote and the sale.
 */
export function capCartDiscounts(
  cart: PosCart,
  menu: PosMenu | null,
  capPercent: number,
  promotionMinor?: ReadonlyArray<bigint> | null,
): PosCart {
  if (isLocked(cart)) return cart;
  const overCap = (c: PosCart) => {
    const judged = cartApprovalDiscount(c, menu, promotionMinor);
    if (!judged) return false;
    const value = Number(judged.discount.value);
    return judged.discount.type === 'percentage'
      ? value > capPercent
      : value > (judged.subtotal * capPercent) / 100 + 0.004;
  };
  if (!hasCartLineDiscounts(cart)) {
    return cart.discount && overCap(cart)
      ? setContext(cart, { discount: { type: 'percentage', value: String(capPercent) } })
      : cart;
  }
  let changed = false;
  const lines = cart.lines.map((l, i) => {
    const d = l.discount;
    if (!d || !(Number(d.value) > 0)) return l;
    let lowered: CartDiscount | null = null;
    if (d.type === 'percentage') {
      if (Number(d.value) > capPercent) lowered = { type: 'percentage', value: String(capPercent) };
    } else {
      const view = lineView(l, menu);
      if (view.menuAmountMinor === null || !menu) return l;
      const promo = promotionMinor?.[i] ? toApiAmount(promotionMinor[i]!, menu.currency) : 0;
      const base = toApiAmount(view.menuAmountMinor, menu.currency) - promo;
      // Whole paise, rounded down: never above the cap, never above what was typed.
      const limit = Math.max(0, Math.floor(base * capPercent + 1e-6) / 100);
      if (Number(d.value) > limit + 0.004) lowered = { type: 'fixed', value: limit.toFixed(2) };
    }
    if (!lowered) return l;
    changed = true;
    if (!(Number(lowered.value) > 0)) {
      const { discount: _off, ...rest } = l;
      return rest;
    }
    return { ...l, discount: d.reason ? { ...lowered, reason: d.reason } : lowered };
  });
  let next = changed ? withLines(cart, lines) : cart;
  if (next.discount && overCap(next)) next = setContext(next, { discount: null });
  return next;
}

export type CartContextPatch = Partial<
  Pick<
    PosCart,
    | 'orderType'
    | 'tableId'
    | 'customerId'
    | 'discount'
    | 'salesStaffId'
    | 'priority'
    | 'couponCode'
    | 'pointsToRedeem'
    | 'app'
  >
>;

export function setContext(cart: PosCart, patch: CartContextPatch): PosCart {
  if (isLocked(cart)) return cart;
  const next: { -readonly [K in keyof PosCart]: PosCart[K] } = { ...cart, ...patch };
  // An app order is the app's delivery: never dine-in, and none of our own
  // customer, coupon or points on it (the server refuses them too).
  if (next.app) {
    if (next.orderType !== 'delivery' && next.orderType !== 'takeaway') next.orderType = 'delivery';
    next.customerId = null;
    next.couponCode = null;
    next.pointsToRedeem = null;
  }
  // Choosing another order type leaves the app.
  if ('orderType' in patch && !('app' in patch) && cart.app) next.app = null;
  // A table only belongs to dine-in.
  if (next.orderType !== 'dine_in') next.tableId = null;
  // Points belong to the customer they were offered to (D5).
  const customerChanged = 'customerId' in patch && patch.customerId !== cart.customerId;
  if (!next.customerId || (customerChanged && !('pointsToRedeem' in patch))) {
    next.pointsToRedeem = null;
  }
  // A coupon and a manual discount don't combine (D6): the newer one wins.
  if (next.couponCode && next.discount) {
    if (patch.discount) next.couponCode = null;
    else next.discount = null;
  }
  if (next.pointsToRedeem != null && !(next.pointsToRedeem > 0)) next.pointsToRedeem = null;
  return { ...next, attempt: null };
}

export function cartQuantity(cart: PosCart): number {
  return cart.lines.reduce((n, l) => n + l.quantity, 0);
}

// ── Display (menu figures, never totals) ────────────────────────────────

export interface LineView {
  readonly line: CartLine;
  readonly item: PosItem | null;
  readonly labels: readonly string[];
  /** Menu price × quantity, for the line label. The total is the quote's. */
  readonly menuAmountMinor: bigint | null;
}

export function lineView(line: CartLine, menu: PosMenu | null): LineView {
  const item = menu?.byId.get(line.menuItemId) ?? null;
  if (!item) return { line, item: null, labels: [], menuAmountMinor: null };
  return {
    line,
    item,
    labels: choiceLabels(item, line),
    menuAmountMinor: unitMenuPriceMinor(item, line) * BigInt(line.quantity),
  };
}

// ── Request building (POS-FR-10) ────────────────────────────────────────

type OrderItemDto = Schema<'OrderItemDto'>;
type OptionDto = Schema<'OrderItemModifierDto'>;

/** A minor amount as the JSON number the contract wants (`24050n` → `240.5`). */
export function toApiAmount(minor: bigint, currency: string): number {
  return Number(fromMinorUnits(minor, currency));
}

function optionDto(o: PosOption, currency: string): OptionDto {
  return { id: o.id, name: o.name, price: toApiAmount(o.priceMinor, currency) };
}

export class CartNotSendableError extends Error {
  constructor(readonly lineIds: readonly string[]) {
    super('Some lines need attention before the order can be sent');
  }
}

/**
 * The request items for the cart against the **current** menu: `basePrice`
 * is the item's menu price and every option is the menu's own
 * `{ id, name, price }`, unchanged. Never a generated id or a name-only
 * option; a line that can't be built that way throws instead of guessing.
 */
export function buildOrderItems(cart: PosCart, menu: PosMenu): OrderItemDto[] {
  const bad: string[] = [];
  const items = cart.lines.flatMap((line): OrderItemDto[] => {
    const item = menu.byId.get(line.menuItemId);
    if (!item || !item.isAvailable || line.issue || Object.keys(choiceErrors(item, line)).length) {
      bad.push(line.lineId);
      return [];
    }
    const find = (list: readonly PosOption[], id: string | null) =>
      id ? list.find((o) => o.id === id) : undefined;
    const size = find(item.sizes, line.sizeId);
    const spice = find(item.spiceLevels, line.spiceLevelId);
    const addOns = [
      ...line.addOnIds.map((id) => find(item.addOns, id)),
      ...item.groups.flatMap((g) => (line.groups[g.id] ?? []).map((id) => find(g.options, id))),
    ];
    if (addOns.some((o) => !o) || (line.sizeId && !size) || (line.spiceLevelId && !spice)) {
      bad.push(line.lineId);
      return [];
    }
    const modifiers: NonNullable<OrderItemDto['modifiers']> = {
      ...(size ? { size: optionDto(size, menu.currency) } : {}),
      ...(spice ? { spiceLevel: optionDto(spice, menu.currency) } : {}),
      ...(addOns.length ? { addOns: addOns.map((o) => optionDto(o!, menu.currency)) } : {}),
      ...(line.removals.length ? { removals: [...line.removals] } : {}),
      ...(line.notes ? { specialInstructions: line.notes } : {}),
    };
    // CAT-9: a variant line sends its variant; `basePrice` is its price.
    const variant = variantOf(item, line);
    return [
      {
        menuItemId: item.id,
        name: item.name,
        quantity: line.quantity,
        basePrice: toApiAmount(variant?.priceMinor ?? item.priceMinor, menu.currency),
        ...(variant ? { variantId: variant.id } : {}),
        ...(Object.keys(modifiers).length ? { modifiers } : {}),
        ...(line.stockOverride ? { stockOverride: true } : {}),
        // RX-20: only on a new sale (a round can't carry them).
        ...(lineDiscountDto(line) && !cart.appendTo ? { discount: lineDiscountDto(line)! } : {}),
        ...(line.soldBy && !cart.appendTo ? { soldBy: line.soldBy } : {}),
      },
    ];
  });
  if (bad.length) throw new CartNotSendableError(bad);
  return items;
}

function lineDiscountDto(line: CartLine): Schema<'LineDiscountDto'> | undefined {
  const d = line.discount;
  if (!d) return undefined;
  const value = Number(d.value);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return { type: d.type, value };
}

function discountDto(cart: PosCart): Schema<'DiscountDto'> | undefined {
  const d = cart.discount;
  if (!d) return undefined;
  const value = Number(d.value);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return { type: d.type, value, ...(d.reason ? { reason: d.reason } : {}) };
}

export function quoteBody(
  cart: PosCart,
  menu: PosMenu,
  managerApprovalToken?: string | null,
): Schema<'QuoteOrderDto'> {
  const coupon = cart.couponCode ? normaliseCouponCode(cart.couponCode) || null : null;
  const discount = coupon ? undefined : discountDto(cart);
  const points =
    cart.customerId && cart.pointsToRedeem && cart.pointsToRedeem > 0
      ? Math.trunc(cart.pointsToRedeem)
      : 0;
  return {
    orderType: cart.orderType,
    items: buildOrderItems(cart, menu),
    ...(cart.app ? { orderSource: 'aggregator' as const, channel: cart.app.channel } : {}),
    ...(cart.customerId ? { customerId: cart.customerId } : {}),
    ...(discount ? { discount } : {}),
    ...(cart.salesStaffId ? { salesStaffId: cart.salesStaffId } : {}),
    ...(coupon ? { couponCode: coupon } : {}),
    ...(points > 0 ? { loyaltyRedemption: { points } } : {}),
    ...(managerApprovalToken ? { managerApprovalToken } : {}),
  };
}

export function createBody(
  cart: PosCart,
  menu: PosMenu,
  idempotencyKey: string,
  extra: { tableNumber?: string | null; managerApprovalToken?: string | null } = {},
): Schema<'CreateOrderDto'> {
  const { managerApprovalToken, ...quote } = quoteBody(cart, menu, extra.managerApprovalToken);
  return {
    ...quote,
    orderType: cart.orderType,
    idempotencyKey,
    ...(cart.tableId ? { tableId: cart.tableId } : {}),
    ...(cart.tableId && extra.tableNumber ? { tableNumber: extra.tableNumber } : {}),
    ...(cart.priority && cart.priority !== 'normal' ? { priority: cart.priority } : {}),
    ...(managerApprovalToken ? { managerApprovalToken } : {}),
    ...(cart.app ? { externalOrderId: cart.app.externalOrderId } : {}),
  };
}

/**
 * A stable fingerprint of everything that changes the price or the order:
 * the quote is keyed by it, and Place/Pay need a quote for the current one
 * (POS-FR-18). Line ids and display names are left out.
 */
export function cartHash(cart: PosCart, version: MenuVersion): string {
  return JSON.stringify([
    version,
    cart.orderType,
    cart.tableId,
    cart.customerId,
    cart.discount ? [cart.discount.type, cart.discount.value] : null,
    // Only when set, so an existing cart keeps its hash (and its attempt key).
    ...(cart.couponCode || cart.pointsToRedeem
      ? [{ coupon: cart.couponCode ?? null, points: cart.pointsToRedeem ?? null }]
      : []),
    // An app order prices differently (no GST, no service charge).
    ...(cart.app ? [{ app: cart.app.channel, id: cart.app.externalOrderId }] : []),
    // RX-20: only when set, so an existing cart keeps its hash.
    ...(cart.salesStaffId ? [{ sales: cart.salesStaffId }] : []),
    cart.lines.map((l) => [
      // CAT-9: only when set, so an existing cart keeps its hash.
      ...(l.variantId ? [`v:${l.variantId}`] : []),
      l.menuItemId,
      l.quantity,
      l.sizeId,
      l.spiceLevelId,
      l.addOnIds,
      sortedGroups(l.groups),
      l.removals,
      l.notes,
      l.issue,
      // RX-20: only when set, so an existing cart keeps its hash.
      ...(l.discount ? [`d:${l.discount.type}:${l.discount.value}`] : []),
      ...(l.soldBy ? [`s:${l.soldBy}`] : []),
    ]),
  ]);
}

// ── Re-resolve (POS-FR-11) ──────────────────────────────────────────────

export type ResolveOutcome =
  | { readonly kind: 'removed'; readonly name: string; readonly reason: 'gone' | 'unavailable' }
  | { readonly kind: 'choose-again'; readonly lineId: string; readonly name: string }
  | {
      readonly kind: 'price-changed';
      readonly lineId: string;
      readonly name: string;
      readonly fromMinor: bigint;
      readonly toMinor: bigint;
    };

/**
 * Check a restored cart (reload, held cart, menu publish) against the
 * current menu. Each line is unchanged, re-priced (shown old → new), flagged
 * "Choose again" (an option it used is gone; Place is blocked until fixed),
 * or removed (item gone or sold out) with a notice.
 *
 * `previous` is the menu the cart was built against, when known, so a price
 * change can be shown; without it only removals and flags are reported.
 */
export function resolveCart(
  cart: PosCart,
  menu: PosMenu,
  previous: PosMenu | null = null,
): { cart: PosCart; outcomes: ResolveOutcome[] } {
  const outcomes: ResolveOutcome[] = [];
  const lines: CartLine[] = [];
  for (const line of cart.lines) {
    const item = menu.byId.get(line.menuItemId);
    if (!item || !item.isAvailable) {
      outcomes.push({ kind: 'removed', name: line.name, reason: item ? 'unavailable' : 'gone' });
      continue;
    }
    const known = (list: readonly PosOption[], id: string | null) =>
      !id || list.some((o) => o.id === id);
    const optionsKnown =
      (!line.variantId || (item.variants ?? []).some((v) => v.id === line.variantId)) &&
      known(item.sizes, line.sizeId) &&
      known(item.spiceLevels, line.spiceLevelId) &&
      line.addOnIds.every((id) => item.addOns.some((o) => o.id === id)) &&
      Object.entries(line.groups).every(([gid, ids]) => {
        const g = item.groups.find((x) => x.id === gid);
        return ids.length === 0 || (!!g && ids.every((id) => g.options.some((o) => o.id === id)));
      }) &&
      line.removals.every((r) => item.removals.includes(r));
    if (!optionsKnown || Object.keys(choiceErrors(item, line)).length > 0) {
      if (!line.issue)
        outcomes.push({ kind: 'choose-again', lineId: line.lineId, name: item.name });
      lines.push({ ...line, issue: line.issue ?? 'An option on this line changed. Choose again.' });
      continue;
    }
    const before = previous?.byId.get(line.menuItemId);
    if (before) {
      const fromMinor = unitMenuPriceMinor(before, line);
      const toMinor = unitMenuPriceMinor(item, line);
      if (fromMinor !== toMinor) {
        outcomes.push({
          kind: 'price-changed',
          lineId: line.lineId,
          name: item.name,
          fromMinor,
          toMinor,
        });
      }
    }
    lines.push({ ...line, name: item.name, resolvedAt: menu.version });
  }
  return { cart: { ...cart, lines }, outcomes };
}

/** Flag the lines a contract 400 names ("Price mismatch for size …" on Burger, POS-FR-19). */
export function flagLinesFromMessage(cart: PosCart, message: string): PosCart {
  const hit = cart.lines.filter((l) => l.name && message.includes(`"${l.name}"`));
  if (hit.length === 0) return cart;
  return {
    ...cart,
    lines: cart.lines.map((l) => (hit.includes(l) ? { ...l, issue: message } : l)),
  };
}

/**
 * Flag the line a 400 `ORDER_ITEM_INVALID` points at (`details.lineIndex` is
 * the index in the request's `items`, which is the cart's line order because
 * the builder sends every line or none).
 */
export function flagLine(cart: PosCart, lineIndex: number, message: string): PosCart {
  const line = cart.lines[lineIndex];
  if (!line) return cart;
  return {
    ...cart,
    lines: cart.lines.map((l, i) => (i === lineIndex ? { ...l, issue: message } : l)),
  };
}
