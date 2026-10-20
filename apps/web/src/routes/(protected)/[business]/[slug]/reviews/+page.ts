import { uiCapabilities } from '@ocopus/domain/browser';
import type { PageLoad } from './$types';

/**
 * The staff Reviews gate: the nav entry's own capability (`nav.reviews`,
 * the reviews list route: MANAGER+), from the caller's evaluated set.
 */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { reviews: null };
  const r = uiCapabilities(data.capabilities).result('nav.reviews');
  return { reviews: { read: r.allowed, reason: r.allowed ? null : r.reason } };
};
