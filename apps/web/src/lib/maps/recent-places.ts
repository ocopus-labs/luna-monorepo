import {
  STORAGE_KEYS,
  browserStorage,
  businessScoped,
  readStored,
  removeStored,
  writeStored,
} from '@ocopus/client-core';
import type { RecentPlace, RecentStore } from '@ocopus/ui/maps';

/**
 * Recent place searches for `PlaceSearch` / `LocationField` (MAP-2), kept in
 * the storage registry's `mapsRecent`: per signed-in user and business, so a
 * shared till never shows another person's or business's places, and
 * cleared on sign-out with every other `u:` key. Staff surfaces only: never
 * pass it for a guest's or customer's address (MAP-4).
 */
export function recentPlacesStore(userId: string, businessId: string): RecentStore {
  const def = businessScoped(STORAGE_KEYS.mapsRecent, businessId);
  const areas = browserStorage();
  return {
    read: () => readStored<RecentPlace[]>(areas, def, userId),
    write: (list) => writeStored(areas, def, list, userId),
    clear: () => removeStored(areas, def, userId),
  };
}
