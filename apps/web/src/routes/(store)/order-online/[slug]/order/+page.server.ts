import { homeFeatured } from '$lib/server/home-featured';
import type { PageServerLoad } from './$types';

/** The home's dishes when the page renders the home without the online menu (CX2). */
export const load: PageServerLoad = async (event) => {
  const parent = await event.parent();
  if (parent.state !== 'ok') return { featured: null };
  return { featured: await homeFeatured(event, parent) };
};
