import {
  addToCart,
  browserStorage,
  capCartDiscounts,
  cartApprovalDiscount,
  setLineDiscount,
  setLineSoldBy,
  emptyCart,
  isLocked,
  isPlaced,
  isUnresolved,
  parkSale,
  readDeviceOrderType,
  readOpenCart,
  readParkedSales,
  startingOrderType,
  unparkSale,
  writeDeviceOrderType,
  removeLine,
  resolveCart,
  restoreLine,
  setContext,
  setLineQuantity,
  updateLineChoices,
  writeOpenCart,
  type AddResult,
  type CartDiscount,
  type CartLine,
  type LineChoices,
  type ParkedSale,
  type PosCart,
  type PosCustomer,
  type PosItem,
  type PosMenu,
  type ResolveOutcome,
} from '@ocopus/client-core';
import {
  normalizeExternalOrderId,
  type OrderPriority,
  type OrderType,
} from '@ocopus/domain/browser';
import type { PosPage } from './access';

/** A manager's approval for the current discount, in memory only (POS-FR-70). */
export interface HeldApproval {
  readonly token: string;
  readonly approverName: string;
  /** The discount it was issued for; any other discount drops it. */
  readonly discountKey: string;
}

export const discountKey = (d: CartDiscount | null) => (d ? `${d.type}:${Number(d.value)}` : '');

/**
 * RX-20: the discount the STAFF cap and a manager's approval are for: the
 * bill's own, or with line discounts one fixed figure for all of them
 * (`cartApprovalDiscount`, the server's `billDiscountForApproval`).
 */
export const approvalDiscountOf = (
  cart: PosCart,
  menu: PosMenu | null,
  /** RX-21: the last quote's scheme amounts per cart line (see `cartApprovalDiscount`). */
  promotionMinor?: ReadonlyArray<bigint> | null,
): CartDiscount | null => cartApprovalDiscount(cart, menu, promotionMinor)?.discount ?? null;

/**
 * The order being built on this till: the cart (persisted per user +
 * business), the attached customer (memory only, POS-FR-14), the selected
 * line, and the notices from re-checking against the menu. Every change goes
 * through a method here so it is persisted in one place. The cart is
 * immutable data, held in `$state.raw` and replaced on each change.
 */
export class Register {
  cart = $state.raw<PosCart>(emptyCart('takeaway'));
  customer = $state.raw<PosCustomer | null>(null);
  approval = $state.raw<HeldApproval | null>(null);
  /** What changed when the cart was last checked against the menu (POS-FR-11). */
  notices = $state.raw<ResolveOutcome[]>([]);
  /** The line whose edits are open in the ticket (one at a time). */
  selected = $state<string | null>(null);
  /** The line just added, for its brief highlight. */
  justAdded = $state<string | null>(null);
  /** Sales held on this till (QA P2-2), newest first. */
  parked = $state.raw<ParkedSale[]>([]);
  #resolvedVersion: number | null = null;
  /**
   * The sale on screen is paid (or captured offline): it stays on screen
   * for the Paid state, but is no longer stored, so a reload, a route change
   * or a closed tab can never bring it back to be rung up again.
   */
  #consumed = $state(false);
  #menu: PosMenu | null = null;
  readonly page: PosPage;

  constructor(page: PosPage) {
    this.page = page;
    const stored = readOpenCart(browserStorage(), page.userId, page.businessId);
    const types = page.access.orderTypes;
    if (stored) {
      this.cart = types.includes(stored.orderType)
        ? stored
        : { ...stored, orderType: this.startingType, tableId: null };
    } else {
      this.cart = emptyCart(this.startingType);
    }
    this.parked = readParkedSales(browserStorage(), page.userId, page.businessId);
  }

  /**
   * QA P1-8: the type a new sale starts as: the last type picked on this
   * till, else the business's default (a cafe: takeaway), else the first.
   */
  get startingType(): OrderType {
    return startingOrderType(
      this.page.access.orderTypes,
      readDeviceOrderType(browserStorage(), this.page.businessId),
      this.page.defaultOrderType ?? null,
    );
  }

  /** No edits: an attempt is unresolved, or the cart's order already exists ({@link placed}). */
  get locked(): boolean {
    return isLocked(this.cart);
  }

  /** The last attempt was sent and its outcome is unknown: retry resends its key. */
  get unresolved(): boolean {
    return isUnresolved(this.cart);
  }

  /**
   * The cart already created its order, still unpaid (a reload on the
   * payment screen): Charge resumes that order and never creates another.
   */
  get placed(): boolean {
    return isPlaced(this.cart);
  }

  /** The sale on screen is paid and no longer stored (see {@link consume}). */
  get consumed(): boolean {
    return this.#consumed;
  }

  #commit(cart: PosCart) {
    this.cart = cart;
    if (!this.#consumed) {
      writeOpenCart(browserStorage(), this.page.userId, this.page.businessId, cart);
    }
    if (
      this.approval &&
      this.approval.discountKey !== discountKey(approvalDiscountOf(cart, this.#menu))
    ) {
      this.approval = null;
    }
    if (this.selected && !cart.lines.some((l) => l.lineId === this.selected)) this.selected = null;
  }

  /**
   * The sale on screen is settled: paid online (an order or an instant
   * sale the server confirmed) or captured into the offline outbox. Its
   * stored copy goes now, not on New order; the cart stays in memory for
   * the Paid screen until {@link reset}. Never call this for an attempt whose
   * outcome is unknown: that cart (and its key) must survive a reload.
   */
  consume() {
    // An unresolved attempt keeps its stored key: a reload must resend it.
    if (isUnresolved(this.cart)) return;
    this.#consumed = true;
    writeOpenCart(
      browserStorage(),
      this.page.userId,
      this.page.businessId,
      emptyCart(this.cart.orderType),
    );
  }

  /** Replace the whole cart (attempt bookkeeping, flags from the server). */
  replace(cart: PosCart) {
    this.#commit(cart);
  }

  /** Check the cart against a (new) menu: after a reload, a publish, a catalog edit. */
  resolveAgainst(menu: PosMenu, force = false) {
    if (!force && this.#resolvedVersion === menu.version && this.#menu === menu) return;
    const previous = this.#menu;
    this.#menu = menu;
    this.#resolvedVersion = menu.version;
    if (this.cart.lines.length === 0) return;
    // Its order exists: the lines are the server's now, not the menu's.
    if (isPlaced(this.cart)) return;
    const { cart, outcomes } = resolveCart(this.cart, menu, previous);
    if (outcomes.length > 0) this.notices = outcomes;
    this.#commit(cart);
  }

  dismissNotices() {
    this.notices = [];
  }

  add(item: PosItem, choices: LineChoices, menu: PosMenu, quantity = 1): AddResult {
    const result = addToCart(
      this.cart,
      item,
      choices,
      menu.version,
      () => crypto.randomUUID(),
      quantity,
    );
    if (result.ok) {
      this.#commit(result.cart);
      this.justAdded = result.lineId;
    }
    return result;
  }

  editLine(lineId: string, item: PosItem, choices: LineChoices, menu: PosMenu) {
    this.#commit(updateLineChoices(this.cart, lineId, item, choices, menu.version));
  }

  setQuantity(lineId: string, quantity: number) {
    this.#commit(setLineQuantity(this.cart, lineId, quantity));
  }

  /** Remove a line; returns what is needed to undo it (5 s, POS-FR-13). */
  remove(lineId: string): { line: CartLine; index: number } | null {
    const index = this.cart.lines.findIndex((l) => l.lineId === lineId);
    if (index < 0 || this.locked) return null;
    const line = this.cart.lines[index]!;
    this.#commit(removeLine(this.cart, lineId));
    return { line, index };
  }

  undoRemove(removed: { line: CartLine; index: number }) {
    this.#commit(restoreLine(this.cart, removed.line, removed.index));
  }

  select(lineId: string | null) {
    this.selected = this.selected === lineId ? null : lineId;
  }

  /** The cashier picked a type: it sticks on this till for the next sales (QA P1-8). */
  setOrderType(orderType: OrderType) {
    if (this.cart.appendTo) return;
    writeDeviceOrderType(browserStorage(), this.page.businessId, orderType);
    this.#commit(setContext(this.cart, { orderType }));
  }

  /**
   * AG-05: ring this up as an order Swiggy/Zomato already took (or `null` to
   * make it a till order again). Clears the table, customer, coupon and
   * points, which an app order never carries.
   */
  setApp(app: PosCart['app']) {
    if (this.cart.appendTo) return;
    // Stored as the server will (no `#`, no spaces, upper case), so the chip,
    // the KOT and the duplicate check all say the same id.
    const id = app ? (normalizeExternalOrderId(app.externalOrderId) ?? app.externalOrderId) : null;
    this.#commit(
      setContext(this.cart, { app: app && id ? { ...app, externalOrderId: id } : null }),
    );
  }

  setTable(tableId: string | null) {
    if (this.cart.appendTo) return;
    this.#commit(
      setContext(this.cart, { tableId, ...(tableId ? { orderType: 'dine_in' as const } : {}) }),
    );
  }

  setCustomer(customer: PosCustomer | null) {
    this.customer = customer;
    this.#commit(setContext(this.cart, { customerId: customer?.id ?? null }));
  }

  /** A manual discount; refused while a coupon is on the bill (D6, `COUPON_DISCOUNT_LOCKED`). */
  setDiscount(discount: CartDiscount | null) {
    if (discount && this.cart.couponCode) return;
    this.#commit(setContext(this.cart, { discount }));
  }

  /**
   * QA-F2 (POS-3): "Set to 20%": bring the bill's and the lines' discounts
   * within the STAFF cap (`capCartDiscounts`), not a bill discount on top of
   * an over-the-cap line discount.
   */
  capDiscounts(capPercent: number, promotionMinor?: ReadonlyArray<bigint> | null) {
    this.#commit(capCartDiscounts(this.cart, this.#menu, capPercent, promotionMinor));
  }

  /** QA-F2 (POS-3): "Remove" on the over-the-limit notice: every manual discount, bill and lines. */
  clearDiscounts() {
    let cart = setContext(this.cart, { discount: null });
    for (const l of cart.lines) if (l.discount) cart = setLineDiscount(cart, l.lineId, null);
    this.#commit(cart);
  }

  /** RX-20: a discount on one line (`null` takes it off); before the bill's discount. */
  setLineDiscount(lineId: string, discount: CartDiscount | null) {
    this.#commit(setLineDiscount(this.cart, lineId, discount));
  }

  /** RX-20: who sold one line (a user id), or `null` for the sale's salesperson. */
  setLineSoldBy(lineId: string, userId: string | null) {
    this.#commit(setLineSoldBy(this.cart, lineId, userId));
  }

  /** RX-20: the sale's salesperson (a user id), or `null` for none. */
  setSalesperson(userId: string | null) {
    if (this.cart.appendTo) return;
    this.#commit(setContext(this.cart, { salesStaffId: userId }));
  }

  /** A coupon code the server has just priced, or `null` to take it off. Never with a discount. */
  setCoupon(code: string | null) {
    if (code && this.cart.discount) return;
    this.#commit(setContext(this.cart, { couponCode: code }));
  }

  /** Points the attached customer pays with, or `null`/0 to take them off (POS only, D5). */
  setPoints(points: number | null) {
    if (points && !this.cart.customerId) return;
    this.#commit(setContext(this.cart, { pointsToRedeem: points && points > 0 ? points : null }));
  }

  setPriority(priority: OrderPriority) {
    this.#commit(setContext(this.cart, { priority }));
  }

  /** Start a later round for an open order: its lines go to `POST …/orders/:id/items`. */
  startRound(order: { id: string; orderNumber: string; tableNumber: string | null }) {
    this.customer = null;
    this.approval = null;
    this.notices = [];
    this.selected = null;
    this.#consumed = false;
    this.#commit({
      ...emptyCart('dine_in'),
      appendTo: {
        orderId: order.id,
        orderNumber: order.orderNumber,
        tableNumber: order.tableNumber,
      },
    });
  }

  /** Clear the order and every piece of its context (POS-FR-15). */
  reset() {
    this.customer = null;
    this.approval = null;
    this.notices = [];
    this.selected = null;
    this.justAdded = null;
    this.#consumed = false;
    this.#commit(emptyCart(this.startingType));
  }

  /**
   * QA P2-2: hold the open sale on this till and start a fresh one. The
   * customer (memory only) and a manager's approval are not kept.
   */
  hold(label = ''): 'ok' | 'empty' | 'locked' | 'round' | 'full' {
    // A paid sale is never held: recalling it would ring it up again.
    if (this.#consumed) return 'empty';
    const result = parkSale(browserStorage(), this.page.userId, this.page.businessId, this.cart, {
      id: crypto.randomUUID(),
      label,
    });
    if (!result.ok) return result.reason;
    this.parked = result.list;
    this.reset();
    return 'ok';
  }

  /**
   * Bring a held sale back. Refused while the open sale has lines (hold or
   * clear it first); its lines are re-checked against the menu on the next
   * resolve, as after a reload.
   */
  recall(id: string): 'ok' | 'busy' | 'gone' {
    if (this.cart.lines.length > 0 || this.cart.appendTo) return 'busy';
    const { sale, list } = unparkSale(browserStorage(), this.page.userId, this.page.businessId, id);
    this.parked = list;
    if (!sale) return 'gone';
    const types = this.page.access.orderTypes;
    const cart = types.includes(sale.cart.orderType)
      ? sale.cart
      : { ...sale.cart, orderType: this.startingType, tableId: null };
    this.customer = null;
    this.approval = null;
    this.notices = [];
    this.selected = null;
    this.#consumed = false;
    this.#commit({ ...cart, attempt: null });
    if (this.#menu) this.resolveAgainst(this.#menu, true);
    return 'ok';
  }

  /** Throw a held sale away. */
  discardHeld(id: string): ParkedSale | null {
    const { sale, list } = unparkSale(browserStorage(), this.page.userId, this.page.businessId, id);
    this.parked = list;
    return sale;
  }

  /** Undo a discard: the held sale goes back on the list as it was. */
  restoreHeld(sale: ParkedSale) {
    const result = parkSale(browserStorage(), this.page.userId, this.page.businessId, sale.cart, {
      id: sale.id,
      label: sale.label,
      now: sale.heldAt,
    });
    if (result.ok) this.parked = [...result.list].sort((a, b) => b.heldAt - a.heldAt);
  }
}
