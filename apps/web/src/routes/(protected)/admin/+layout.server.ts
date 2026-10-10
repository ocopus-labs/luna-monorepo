import { error } from '@sveltejs/kit';
import { fetchAdminMaintenance, fetchStepUp } from '@ocopus/client-core';
import { serverApi } from '$lib/server/api';
import type { LayoutServerLoad } from './$types';

/**
 * The admin console (platform-admin brief §2.1, §8): SUPER_ADMIN only. Anyone
 * else gets a 404, not a 403, so the console isn't advertised. The API
 * guards every `/admin` route on its own (`@Roles([SUPER_ADMIN])`, 2FA on).
 *
 * The shell needs two facts before any page: whether 2FA is on (the console
 * refuses to work without it, D15) and whether maintenance is on (the
 * persistent banner, pa20). Neither read blocks the shell when it fails.
 */
export const load: LayoutServerLoad = async (event) => {
  const { user } = await event.parent();
  if (user.role !== 'super_admin') {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  event.depends('admin:shell');
  const api = serverApi(event);
  const [stepUp, maintenance] = await Promise.all([
    fetchStepUp(api.staff).catch(() => null),
    fetchAdminMaintenance(api.staff).catch(() => null),
  ]);
  return {
    twoFactorBlocked: !!stepUp && stepUp.twoFactorRequired && !stepUp.twoFactorEnabled,
    maintenance: maintenance?.on
      ? { message: maintenance.message ?? null, until: maintenance.until ?? null }
      : null,
  };
};
