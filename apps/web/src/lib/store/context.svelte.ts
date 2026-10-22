import { getContext, setContext } from 'svelte';
import {
  browserStorage,
  fetchTableInfo,
  onlineCartStore,
  tableCartStore,
  type StoreConfig,
  type StoreMenu,
  type TableInfo,
} from '@ocopus/client-core';
import { CartState } from './cart-state.svelte';
import { DeliverySpotState } from './delivery-spot.svelte';
import { storeClient } from './customer.svelte';

/**
 * One cart per store page tree: the layout creates it, the menu, checkout and
 * account pages share it (so the cart survives moving between them).
 */
// A string, not a Symbol: a second evaluation of this module (HMR) must find it.
const KEY = 'ocopus:store';

export interface OnlineStore {
  readonly mode: 'online';
  readonly slug: string;
  /** Re-read in the browser (open / closed stays current on a long-open tab). */
  config: StoreConfig;
  readonly menu: StoreMenu;
  readonly cart: CartState;
  /** Where the guest wants delivery (CX7): the chip, cart and checkout share it. */
  readonly delivery: DeliverySpotState;
}

export interface TableStore {
  readonly mode: 'table';
  readonly slug: string;
  readonly table: string;
  readonly tableToken: string | null;
  /** Server-rendered, then re-read by `recheckTable` (reactive). */
  readonly info: TableInfo;
  readonly menu: StoreMenu;
  readonly cart: CartState;
  /**
   * Re-read the table check in the browser ("Try again" after "Ask a staff
   * member to seat you", BE-OO-25). The cart is untouched. Throws when the
   * restaurant can't be reached; `info` then stays as it was.
   */
  recheckTable(): Promise<TableInfo>;
}

export function provideOnlineStore(
  slug: string,
  config: StoreConfig,
  menu: StoreMenu,
): OnlineStore {
  const cart = new CartState({
    mode: 'online',
    slug,
    store: onlineCartStore(browserStorage(), slug),
    defaultOrderType: config.orderTypes[0] ?? 'takeaway',
  });
  const holder = $state({ config });
  const delivery = new DeliverySpotState(slug, cart);
  const store: OnlineStore = {
    mode: 'online',
    slug,
    get config() {
      return holder.config;
    },
    set config(next: StoreConfig) {
      holder.config = next;
    },
    menu,
    cart,
    delivery,
  };
  setContext(KEY, store);
  return store;
}

export function provideTableStore(
  slug: string,
  table: string,
  tableToken: string | null,
  info: TableInfo,
  menu: StoreMenu,
): TableStore {
  const cart = new CartState({
    mode: 'table',
    slug,
    store: tableCartStore(browserStorage(), slug, table),
  });
  let current = $state.raw(info);
  const store: TableStore = {
    mode: 'table',
    slug,
    table,
    tableToken,
    get info() {
      return current;
    },
    menu,
    cart,
    async recheckTable() {
      current = await fetchTableInfo(storeClient(), slug, {
        tableNumber: table,
        ...(tableToken && { token: tableToken }),
      });
      return current;
    },
  };
  setContext(KEY, store);
  return store;
}

export function onlineStore(): OnlineStore {
  return getContext<OnlineStore>(KEY);
}

export function tableStore(): TableStore {
  return getContext<TableStore>(KEY);
}

export { openingTime, storeStatus } from './hours';
