/**
 * The part loader of one map: the `geo` part, then the map's regions
 * registered with ECharts under `key` before the chart is created (once per
 * key and page). `EChart` awaits it like any part.
 */
import { chartParts, type PartLoader } from '../engine/chart-parts';
import { toGeoJson, type GeoRegion } from '../options/geo-shape';

const registered = new Set<string>();

export function mapPart(key: string, regions: readonly GeoRegion[]): PartLoader {
  return async () => {
    const part = await chartParts.geo();
    return {
      register() {
        part.register();
        if (registered.has(key)) return;
        part.registerMap(key, toGeoJson(regions));
        registered.add(key);
      },
    };
  };
}

/** The key a map's regions are registered under (one state's districts are their own map). */
export function mapKey(map: string, within?: string | null): string {
  return within ? `${map}:${within}` : map;
}
