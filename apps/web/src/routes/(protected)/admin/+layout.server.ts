import { error } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';

/**
 * The admin console (platform-admin brief §2.1, §8): SUPER_ADMIN only. Anyone
 * else gets a 404, not a 403, so the console isn't advertised. The API
 * guards every `/admin` route on its own (`@Roles([SUPER_ADMIN])`).
 */
export const load: LayoutServerLoad = async ({ parent }) => {
  const { user } = await parent();
  if (user.role !== 'super_admin') {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  return {};
};
