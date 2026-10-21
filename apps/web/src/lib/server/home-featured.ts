import { fetchBrowseMenu, type StoreHome, type StoreMenu } from '@ocopus/client-core';
import type { RequestEvent } from '@sveltejs/kit';
import { pickFeatured } from '$lib/store/featured';
import { serverStoreClient } from './store';

/**
 * The home's dish row when the business doesn't take orders online (CX2):
 * the ordering pages already hold the menu, so only then is the browse menu
 * read, on the server, and only the picked dishes go to the page (not the
 * whole menu). A failure leaves the row out; the home still renders.
 */
export async function homeFeatured(
  event: Pick<RequestEvent, 'fetch' | 'getClientAddress'>,
  parent: { readonly home: StoreHome | null; readonly menu: StoreMenu | null },
): Promise<ReturnType<typeof pickFeatured> | null> {
  const home = parent.home;
  if (!home || parent.menu || home.storefront.recommended === false) return null;
  try {
    return pickFeatured(await fetchBrowseMenu(serverStoreClient(event), home.business.slug), home.storefront);
  } catch {
    return null;
  }
}
