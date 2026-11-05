import type { LatLng } from './config';

/**
 * Recent place searches (MAP-2): the places the person picked (one-line
 * label, point, Mapbox's id), newest first, at most `RECENT_MAX`. Never
 * sent to us or to Mapbox; no query text.
 *
 * Off unless the caller passes a `RecentStore`. The app supplies one over
 * its storage registry (`apps/web` `$lib/maps/recent-places.ts`: per user
 * and business, cleared on sign-out), so a shared till never shows one
 * person's or business's places to the next. Never pass one for a guest's
 * or customer's address (MAP-4).
 */
export const RECENT_MAX = 5;

export interface RecentPlace {
  placeId: string | null;
  label: string;
  at: LatLng;
}

/** Where recents live; the app's implementation decides scope and lifetime. */
export interface RecentStore {
  read(): unknown;
  write(list: RecentPlace[]): void;
  clear(): void;
}

const finitePoint = (at: LatLng | undefined) =>
  Number.isFinite(at?.lat) && Number.isFinite(at?.lng);
const validId = (id: unknown) => id === null || typeof id === 'string';

const valid = (r: unknown): r is RecentPlace => {
  const v = r as RecentPlace | null;
  return !!v && typeof v.label === 'string' && !!v.label && validId(v.placeId) && finitePoint(v.at);
};

export function readRecent(store: RecentStore | null | undefined): RecentPlace[] {
  try {
    const list = store?.read();
    return Array.isArray(list) ? list.filter(valid).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function rememberRecent(
  store: RecentStore | null | undefined,
  place: RecentPlace,
): RecentPlace[] {
  if (!store) return [];
  const same = (r: RecentPlace) =>
    (place.placeId && r.placeId === place.placeId) ||
    r.label.toLowerCase() === place.label.toLowerCase();
  const next = [
    { placeId: place.placeId, label: place.label.slice(0, 200), at: place.at },
    ...readRecent(store).filter((r) => !same(r)),
  ].slice(0, RECENT_MAX);
  try {
    store.write(next);
  } catch {
    // Full or blocked: recents are a convenience.
  }
  return next;
}

export function clearRecent(store: RecentStore | null | undefined): void {
  try {
    store?.clear();
  } catch {
    // Blocked: nothing kept anyway.
  }
}

/** A store in memory (stories, tests). */
export function memoryRecentStore(initial: RecentPlace[] = []): RecentStore {
  let list: unknown = initial;
  return {
    read: () => list,
    write: (next) => void (list = next),
    clear: () => void (list = []),
  };
}
