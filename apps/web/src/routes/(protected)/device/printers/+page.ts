import { fetchStations, toPresentedError, type KitchenStation } from '@ocopus/client-core';
import { deviceProfile } from '$lib/device/profile.svelte';
import { loadApi } from '$lib/load/api';
import { IS_SPA } from '$lib/platform';
import type { PageLoad } from './$types';

/**
 * This device's printers (TAURI-05 / NAT-05, tauri-offline-brief §3.10). The
 * printers themselves are device config; the kitchen stations come from the
 * business this device opens (the paired business, or the one last opened
 * on a personal phone), for the station → printer map. The web build has no
 * native printing and shows how printing works there instead.
 */
export const load: PageLoad = async (event) => {
  const { user } = await event.parent();
  const empty = { stations: [] as KitchenStation[], stationsError: null as string | null };
  if (!IS_SPA) return { app: false, business: null, ...empty };
  deviceProfile.load(user.id);
  const business = deviceProfile.shared?.business ?? deviceProfile.personal?.lastBusiness ?? null;
  if (!business) return { app: true, business: null, ...empty };
  event.depends('app:printer-stations');
  try {
    const stations = await fetchStations(loadApi(event).staff, business.id);
    return {
      app: true,
      business,
      stations: stations.filter((s) => s.isActive),
      stationsError: null,
    };
  } catch (e) {
    return { app: true, business, stations: [], stationsError: toPresentedError(e).message };
  }
};
