import { error } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/**
 * Any tenant path without a page yet 404s inside the tenant shell (with its
 * nav), instead of falling through to the root error page.
 */
export const load: PageLoad = () => {
  error(404, { message: "This page doesn't exist yet.", kind: 'not-found' });
};
