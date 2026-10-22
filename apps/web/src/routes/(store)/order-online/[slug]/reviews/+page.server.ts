import { fetchBrowseMenu, fetchPublicReviews, type PublicReviewList, type StoreMenu } from '@ocopus/client-core';
import { classifyStoreError, redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import type { PageServerLoad } from './$types';

/**
 * `/<slug>/reviews` (consumer-pages-plan v2 §7.1, CX9): the business's
 * public visit reviews, server-rendered and indexable (no rating JSON-LD,
 * §7.3). A 404 while the owner keeps reviews private. The guest's own star
 * filter is `?stars=`; `?tab=dishes` lists dishes by "liked %" when the
 * owner shows dish ratings (the menu projection already carries them).
 */
export const load: PageServerLoad = async (event) => {
  const parent = await event.parent();
  if (parent.state !== 'ok' || !parent.home) {
    return { list: null as PublicReviewList | null, listState: 'ok' as const, dishMenu: null as StoreMenu | null };
  }
  const slug = parent.home.business.slug;
  const n = Number(event.url.searchParams.get('stars'));
  const rating = Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
  const wantDishes = event.url.searchParams.get('tab') === 'dishes' && parent.home.reviews.dishRatings;
  const client = serverStoreClient(event);
  try {
    const [list, browse] = await Promise.all([
      fetchPublicReviews(client, slug, { rating }),
      // The ordering layout already read the menu; otherwise the browse menu.
      wantDishes && !parent.menu ? fetchBrowseMenu(client, slug).catch(() => null) : Promise.resolve(null),
    ]);
    if (!list.public) event.locals.storeNotFound = true;
    return { list, listState: 'ok' as const, dishMenu: browse };
  } catch (err) {
    redirectOnMaintenance(err, event);
    const state = classifyStoreError(err);
    if (state === 'not-found') event.locals.storeNotFound = true;
    return { list: null, listState: state, dishMenu: null };
  }
};
