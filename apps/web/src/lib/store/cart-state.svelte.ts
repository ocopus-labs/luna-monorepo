import {
  addLine,
  ApiError,
  cartCount,
  displaySubtotal,
  EMPTY_CART,
  quoteOnline,
  quoteTable,
  reconcileCart,
  removeStoreLine,
  setQuantity,
  toOrderItems,
  toPresentedError,
  type Cart,
  type CartStore,
  type LineIssue,
  type OnlineOrderType,
  type StoreCartLine,
  type StoreMenu,
  type StoreQuote,
} from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { storeClient } from './customer.svelte';
import { guestTrack } from './guest-analytics.svelte';
import { menuIndex, type MenuIndex } from './menu-text';

export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * The live cart on a storefront or table page: the client-core cart model,
 * persisted through its adapter, re-resolved against the menu on load
 * (ONL-FR-04), and priced by the server quote (ONL-FR-12): debounced 300 ms,
 * stale responses dropped, line errors attached to their line (ONL-FR-15).
 * Nothing here computes a total the customer pays.
 */
/** Carts alive on this page, so sign-out can empty them (QA-8 P3-4). */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a registry, never rendered
const liveCarts = new Set<WeakRef<CartState>>();

/** Empty every cart open on this page (and its saved copy). */
export function clearLiveCarts(): void {
  for (const ref of liveCarts) {
    const cart = ref.deref();
    if (cart) cart.clear();
    else liveCarts.delete(ref);
  }
}

export class CartState {
  cart = $state<Cart>(EMPTY_CART);
  issues = $state<Record<string, LineIssue>>({});
  quote = $state<StoreQuote | null>(null);
  quoteStatus = $state<'idle' | 'loading' | 'ready' | 'error'>('idle');
  quoteError = $state<string | null>(null);
  /** `ORDER_ITEM_INVALID` from the quote, by line key. */
  lineErrors = $state<Record<string, string>>({});
  deliveryLocation = $state<LatLng | null>(null);
  /** Today's menu (from `init`), for the lines' names in the guest's language (i18n PR 4). */
  menu = $state.raw<StoreMenu | null>(null);
  readonly index: MenuIndex = $derived(menuIndex(this.menu));

  readonly count = $derived(cartCount(this.cart));
  /** Display only, until the first quote lands. */
  readonly roughSubtotal = $derived(displaySubtotal(this.cart));
  readonly hasProblems = $derived(
    Object.keys(this.issues).length > 0 || Object.keys(this.lineErrors).length > 0,
  );

  #seq = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #abort: AbortController | undefined;

  constructor(
    private readonly opts: {
      mode: 'online' | 'table';
      slug: string;
      store: CartStore;
      defaultOrderType?: OnlineOrderType;
    },
  ) {
    liveCarts.add(new WeakRef(this));
  }

  /** Restore the saved cart, re-resolved against today's menu. */
  init(menu: StoreMenu): void {
    this.menu = menu;
    const saved = this.opts.store.read();
    const { cart, issues } = reconcileCart(saved, menu);
    this.cart = {
      ...cart,
      orderType: cart.orderType ?? this.opts.defaultOrderType,
    };
    this.issues = issues;
    this.persist();
    this.requestQuote();
  }

  private persist(): void {
    this.opts.store.write(this.cart);
  }

  private changed(): void {
    this.persist();
    this.requestQuote();
  }

  /** Where the guest is ordering from (product analytics). */
  get surface(): 'qr' | 'online' {
    return this.opts.mode === 'table' ? 'qr' : 'online';
  }

  /** A line the guest added (`reorder`: copied from a past order, not counted as an add). */
  add(line: Omit<StoreCartLine, 'key'>, source: 'guest' | 'reorder' = 'guest'): void {
    this.cart = addLine(this.cart, line);
    this.changed();
    if (source === 'guest') guestTrack('guest_item_added');
  }

  setQuantity(key: string, quantity: number): void {
    this.cart = setQuantity(this.cart, key, quantity);
    if (quantity <= 0) this.forget(key);
    this.changed();
  }

  remove(key: string): void {
    this.cart = removeStoreLine(this.cart, key);
    this.forget(key);
    this.changed();
  }

  /** The customer saw a flagged line and kept it (price changed). */
  acknowledge(key: string): void {
    this.forget(key);
  }

  private forget(key: string): void {
    if (key in this.issues) {
      const { [key]: _, ...rest } = this.issues;
      this.issues = rest;
    }
    if (key in this.lineErrors) {
      const { [key]: _, ...rest } = this.lineErrors;
      this.lineErrors = rest;
    }
  }

  setOrderType(orderType: OnlineOrderType): void {
    this.cart = { ...this.cart, orderType };
    this.changed();
  }

  setCoupon(code: string | undefined): void {
    this.cart = { ...this.cart, couponCode: code?.trim() ? code.trim().toUpperCase() : undefined };
    this.changed();
  }

  setDeliveryLocation(at: LatLng | null): void {
    this.deliveryLocation = at;
    this.requestQuote();
  }

  clear(): void {
    this.cart = { ...EMPTY_CART, orderType: this.cart.orderType };
    this.issues = {};
    this.lineErrors = {};
    this.quote = null;
    this.quoteStatus = 'idle';
    this.opts.store.clear();
  }

  /** Re-quote now (Retry), or after the debounce. */
  requestQuote(delayMs = 300): void {
    clearTimeout(this.#timer);
    if (this.cart.lines.length === 0) {
      this.#abort?.abort();
      this.quote = null;
      this.quoteStatus = 'idle';
      return;
    }
    this.quoteStatus = 'loading';
    this.#timer = setTimeout(() => void this.runQuote(), delayMs);
  }

  private async runQuote(): Promise<void> {
    const seq = ++this.#seq;
    this.#abort?.abort();
    const abort = new AbortController();
    this.#abort = abort;
    const lines = this.cart.lines;
    try {
      const items = toOrderItems(this.cart);
      const quote =
        this.opts.mode === 'online'
          ? await quoteOnline(
              storeClient(),
              this.opts.slug,
              {
                items,
                orderType: this.cart.orderType ?? 'takeaway',
                ...(this.cart.orderType === 'delivery' &&
                  this.deliveryLocation && { deliveryLocation: this.deliveryLocation }),
                ...(this.cart.couponCode && { couponCode: this.cart.couponCode }),
              },
              abort.signal,
            )
          : await quoteTable(storeClient(), this.opts.slug, { items }, abort.signal);
      if (seq !== this.#seq) return;
      this.quote = quote;
      this.quoteStatus = 'ready';
      this.quoteError = null;
      this.lineErrors = {};
    } catch (err) {
      if (seq !== this.#seq || abort.signal.aborted) return;
      this.quote = null;
      this.quoteStatus = 'error';
      if (err instanceof ApiError) {
        const details = (err.details ?? {}) as { lineIndex?: number };
        // A line the menu refuses, or one that sold out by stock (auto-86):
        // the message lands on that line.
        if (
          (err.code === 'ORDER_ITEM_INVALID' || err.code === 'ITEM_OUT_OF_STOCK') &&
          typeof details.lineIndex === 'number'
        ) {
          const line = lines[details.lineIndex];
          // The server's sentence names the dish (English); outside English
          // the code's own sentence (i18n PR 2).
          if (line) this.lineErrors = { [line.key]: toPresentedError(err).message };
          this.quoteError =
            err.code === 'ITEM_OUT_OF_STOCK' ? m.store_quote_sold_out() : m.store_quote_fix_item();
          return;
        }
        if (err.status === 429) {
          this.quoteError = m.store_quote_busy();
          this.requestQuote(Math.max(1, err.retryAfterSeconds ?? 2) * 1000);
          return;
        }
        this.quoteError = err.message ? toPresentedError(err).message : m.store_quote_failed();
        return;
      }
      this.quoteError = m.store_quote_offline();
    }
  }
}
