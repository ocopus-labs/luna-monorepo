import {
  addToCart,
  browserStorage,
  emptyCart,
  holdSale,
  isLocked,
  readHeldSales,
  readOpenCart,
  removeLine,
  resolveCart,
  restoreLine,
  setContext,
  setLineQuantity,
  takeHeldSale,
  updateLineChoices,
  writeOpenCart,
  type AddResult,
  type CartDiscount,
  type CartLine,
  type HeldSale,
  type LineChoices,
  type PosCart,
  type PosCustomer,
  type PosItem,
  type PosMenu,
  type ResolveOutcome,
} from '@ocopus/client-core';
import type { OrderType } from '@ocopus/domain';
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
 * The open sale on this till: the cart (persisted per user + business), the
 * attached customer (memory only, POS-FR-14), parked sales and the notices
 * from re-resolving against the menu. Every change goes through a method
 * here so it is persisted in one place. The cart is immutable data, held in
 * `$state.raw` and replaced on each change.
 */
export class Register {
  cart = $state.raw<PosCart>(emptyCart('takeaway'));
  customer = $state.raw<PosCustomer | null>(null);
  approval = $state.raw<HeldApproval | null>(null);
  held = $state.raw<HeldSale[]>([]);
  /** What changed when the cart was last checked against the menu (POS-FR-11). */
  notices = $state.raw<ResolveOutcome[]>([]);
  #resolvedVersion: number | null = null;
  #menu: PosMenu | null = null;

  readonly page: PosPage;

  constructor(page: PosPage) {
    this.page = page;
    const areas = browserStorage();
    const stored = readOpenCart(areas, page.userId, page.businessId);
    const types = page.access.orderTypes;
    if (stored) {
      this.cart = types.includes(stored.orderType)
        ? stored
        : { ...stored, orderType: types[0]!, tableId: null };
    } else {
      this.cart = emptyCart(types[0] ?? 'takeaway');
    }
    this.held = readHeldSales(areas, page.userId, page.businessId);
  }

  get locked(): boolean {
    return isLocked(this.cart);
  }

  #commit(cart: PosCart) {
    this.cart = cart;
    writeOpenCart(browserStorage(), this.page.userId, this.page.businessId, cart);
    if (this.approval && this.approval.discountKey !== discountKey(cart.discount))
      this.approval = null;
  }

  /** Replace the whole cart (attempt bookkeeping). */
  replace(cart: PosCart) {
    this.#commit(cart);
  }

  /**
   * Check the cart against a (new) menu: on first load after a reload, after
   * a publish, and after resuming a parked sale.
   */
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
    if (result.ok) this.#commit(result.cart);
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

  setOrderType(orderType: OrderType) {
    this.#commit(setContext(this.cart, { orderType }));
  }

  setTable(tableId: string | null) {
    this.#commit(
      setContext(this.cart, { tableId, ...(tableId ? { orderType: 'dine_in' as const } : {}) }),
    );
  }

  setCustomer(customer: PosCustomer | null) {
    this.customer = customer;
    this.#commit(setContext(this.cart, { customerId: customer?.id ?? null }));
  }

  setDiscount(discount: CartDiscount | null) {
    this.#commit(setContext(this.cart, { discount }));
  }

  /** Clear the sale and every piece of its context (POS-FR-15). */
  reset() {
    this.customer = null;
    this.approval = null;
    this.notices = [];
    this.#commit(emptyCart(this.page.access.orderTypes[0] ?? 'takeaway'));
  }

  hold(label: string): ReturnType<typeof holdSale> {
    const result = holdSale(
      browserStorage(),
      this.page.userId,
      this.page.businessId,
      this.cart,
      label,
      () => crypto.randomUUID(),
    );
    if (result.ok) {
      this.held = result.held;
      this.reset();
    }
    return result;
  }

  /** Resume a parked sale; the open one (if any) is parked in its place. */
  resume(id: string, fallbackLabel: string, menu: PosMenu | null): HeldSale | null {
    const areas = browserStorage();
    let parkedCurrent: HeldSale | null = null;
    if (this.cart.lines.length > 0) {
      const r = holdSale(
        areas,
        this.page.userId,
        this.page.businessId,
        this.cart,
        fallbackLabel,
        () => crypto.randomUUID(),
      );
      if (!r.ok) return null;
      parkedCurrent = r.sale;
    }
    const { sale, held } = takeHeldSale(areas, this.page.userId, this.page.businessId, id);
    this.held = held;
    if (!sale) return parkedCurrent;
    this.customer = null;
    this.approval = null;
    const types = this.page.access.orderTypes;
    const cart = types.includes(sale.cart.orderType)
      ? sale.cart
      : { ...sale.cart, orderType: types[0]!, tableId: null };
    this.#commit(cart);
    if (menu) this.resolveAgainst(menu, true);
    return parkedCurrent;
  }

  discardHeld(id: string) {
    this.held = takeHeldSale(browserStorage(), this.page.userId, this.page.businessId, id).held;
  }
}
