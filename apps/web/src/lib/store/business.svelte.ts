import { getContext, setContext } from 'svelte';
import type { StoreHome } from '@ocopus/client-core';
import { storePath } from '$lib/guest-host';

/**
 * The business behind every page under `/<slug>` (CX2): the home payload,
 * which the layout loads whether or not the business takes orders online.
 * The ordering pages add the online store (`./context.svelte`) beside it.
 */
const KEY = 'ocopus:store-business';

export interface GuestBusiness {
  /** Re-read in the browser (open / closed stays current on a long-open tab). */
  home: StoreHome;
  readonly slug: string;
}

export function provideGuestBusiness(home: StoreHome, slug: string): GuestBusiness {
  const holder = $state({ home });
  const business: GuestBusiness = {
    slug,
    get home() {
      return holder.home;
    },
    set home(next: StoreHome) {
      holder.home = next;
    },
  };
  setContext(KEY, business);
  return business;
}

export function guestBusiness(): GuestBusiness {
  return getContext<GuestBusiness>(KEY);
}

/**
 * The business's page links, as route paths made short on the guest host
 * (`/<slug>/menu`) and left as they are on a single origin
 * (`/order-online/<slug>/menu`). Read during render.
 */
export function businessPaths(slug: string) {
  const base = `/order-online/${slug}`;
  return {
    landing: storePath(base),
    home: storePath(`${base}/home`),
    order: storePath(`${base}/order`),
    menu: storePath(`${base}/menu`),
    checkout: storePath(`${base}/checkout`),
    /** The full-page cart (CX4): phones open it from the cart pill. */
    cart: storePath(`${base}/cart`),
    account: storePath(`${base}/account`),
    /** Public visit reviews (CX9); 404 unless the owner shows them. */
    reviews: storePath(`${base}/reviews`),
    /** Book a table (CX12); a calm "not taking bookings" page when it's off. */
    book: storePath(`${base}/book`),
    item: (id: string) => storePath(`${base}/i/${encodeURIComponent(id)}`),
  };
}

/** The route path (not yet made short) of a dish page, for absolute share links. */
export const itemRoutePath = (slug: string, id: string) =>
  `/order-online/${slug}/i/${encodeURIComponent(id)}`;
