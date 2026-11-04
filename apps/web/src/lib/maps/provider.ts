import { mapboxRasterTiles, publicToken } from '@ocopus/ui/maps';
import type { PublicEnv } from '$lib/env-schema';
import { publicEnv } from '$lib/env';

/**
 * Which map provider this deploy uses (maps-plan §3, MAP-1).
 *
 * - `PUBLIC_MAPBOX_TOKEN` set: Mapbox. Surfaces moved to GL JS draw through
 *   `MapView` (`@ocopus/ui/maps`); the ones still on Leaflet (MAP-4..6 move
 *   them) get Mapbox raster tiles, so OpenStreetMap's public tiles, whose
 *   policy forbids commercial traffic, are never used.
 * - Empty (dev, tests, offline builds): Leaflet on `PUBLIC_MAP_TILE_URL`.
 *   An explicitly configured tile host still wins for the Leaflet maps.
 */
export const OSM_PUBLIC_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

export interface MapboxSetup {
  token: string;
  style: string;
}

type MapEnv = Pick<
  PublicEnv,
  'PUBLIC_MAPBOX_TOKEN' | 'PUBLIC_MAPBOX_STYLE' | 'PUBLIC_MAP_TILE_URL' | 'PUBLIC_MAP_TILE_ATTRIBUTION'
>;

export function mapboxSetup(env: MapEnv = publicEnv()): MapboxSetup | null {
  const token = publicToken(env.PUBLIC_MAPBOX_TOKEN);
  return token ? { token, style: env.PUBLIC_MAPBOX_STYLE } : null;
}

export interface LeafletTiles {
  url: string;
  attribution: string;
  /** Leaflet tile options: Mapbox serves 512 px tiles. */
  options: { tileSize?: number; zoomOffset?: number; maxZoom: number };
}

/** The tile layer for the maps still on Leaflet. */
export function leafletTiles(env: MapEnv = publicEnv()): LeafletTiles {
  const mapbox = mapboxSetup(env);
  if (mapbox && env.PUBLIC_MAP_TILE_URL === OSM_PUBLIC_TILES) {
    const tiles = mapboxRasterTiles(mapbox.token);
    return { ...tiles, options: { tileSize: 512, zoomOffset: -1, maxZoom: 19 } };
  }
  return {
    url: env.PUBLIC_MAP_TILE_URL,
    attribution: env.PUBLIC_MAP_TILE_ATTRIBUTION,
    options: { maxZoom: 19 },
  };
}
