import { getContext, setContext } from 'svelte';
import {
  browserStorage,
  onlineCartStore,
  tableCartStore,
  type StoreConfig,
  type StoreMenu,
  type TableInfo,
} from '@ocopus/client-core';
import { CartState } from './cart-state.svelte';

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
}

export interface TableStore {
  readonly mode: 'table';
  readonly slug: string;
  readonly table: string;
  readonly tableToken: string | null;
  readonly info: TableInfo;
  readonly menu: StoreMenu;
  readonly cart: CartState;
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
  const store: TableStore = { mode: 'table', slug, table, tableToken, info, menu, cart };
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
