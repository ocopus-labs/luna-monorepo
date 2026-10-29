/// <reference types="vite/client" />
/**
 * The map assets (VIZ-6), fetched when a map mounts and never bundled: each
 * `?url` import is only the address of a hashed static file Vite emits next
 * to the chunks (so the web app's service worker precaches it with the
 * build, and a map works offline). The boundaries are the Survey of India's
 * (docs/legal/india-map-boundary.md); `scripts/build-geo.mjs` makes them.
 */
import indiaStatesUrl from './data/india-states.json?url';
import indiaDistrictsUrl from './data/india-districts.json?url';
import worldUrl from './data/world.json?url';
import { parseGeo, type GeoAsset, type GeoMapName } from '../options/geo-shape';

export const GEO_URLS: Readonly<Record<GeoMapName, string>> = {
  'india-states': indiaStatesUrl,
  'india-districts': indiaDistrictsUrl,
  world: worldUrl,
};

const cache = new Map<GeoMapName, Promise<GeoAsset>>();

/**
 * The parsed map, fetched once per page (a failed fetch is forgotten, so
 * Retry fetches again).
 */
export function loadGeo(name: GeoMapName, fetcher: typeof fetch = fetch): Promise<GeoAsset> {
  const hit = cache.get(name);
  if (hit) return hit;
  const next = fetcher(GEO_URLS[name])
    .then((res) => {
      if (!res.ok) throw new Error(`map ${name}: HTTP ${res.status}`);
      return res.json() as Promise<unknown>;
    })
    .then((json) => parseGeo(name, json));
  cache.set(name, next);
  next.catch(() => cache.delete(name));
  return next;
}
