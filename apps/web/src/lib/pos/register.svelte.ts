import {
  addToCart,
  browserStorage,
  emptyCart,
  isLocked,
  readOpenCart,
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
  type PosCart,
  type PosCustomer,
  type PosItem,
  type PosMenu,
  type ResolveOutcome,
} from '@ocopus/client-core';
import { normalizeExternalOrderId, type OrderPriority, type OrderType } from '@ocopus/domain/browser';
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
  #resolvedVersion: number | null = null;
  #menu: PosMenu | null = null;
  readonly page: PosPage;

  constructor(page: PosPage) {
    this.page = page;
    const stored = readOpenCart(browserStorage(), page.userId, page.businessId);
    const types = page.access.orderTypes;
    if (stored) {
      this.cart = types.includes(stored.orderType)
        ? stored
        : { ...stored, orderType: types[0]!, tableId: null };
    } else {
      this.cart = emptyCart(types[0] ?? 'takeaway');
    }
  }

  get locked(): boolean {
    return isLocked(this.cart);
  }

  #commit(cart: PosCart) {
    this.cart = cart;
    writeOpenCart(browserStorage(), this.page.userId, this.page.businessId, cart);
    if (this.approval && this.approval.discountKey !== discountKey(cart.discount)) {
      this.approval = null;
    }
    if (this.selected && !cart.lines.some((l) => l.lineId === this.selected)) this.selected = null;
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

  setOrderType(orderType: OrderType) {
    if (this.cart.appendTo) return;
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
    this.#commit(setContext(this.cart, { app: app && id ? { ...app, externalOrderId: id } : null }));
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
    this.#commit(emptyCart(this.page.access.orderTypes[0] ?? 'takeaway'));
  }
}
