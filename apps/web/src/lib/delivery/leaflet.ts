import type * as Leaflet from 'leaflet';
import { leafletTiles } from '$lib/maps/provider';

/**
 * Leaflet for the delivery maps, loaded only when a map mounts (the board
 * and zone bundles stay small), with tiles from `leafletTiles()` (Mapbox's
 * when a token is set, else `PUBLIC_MAP_TILE_URL`) and their attribution.
 * `onTilesFailed` fires once after a few tile errors so
 * the screen can say the map isn't loading (the lists still work).
 */
export async function loadLeaflet(): Promise<typeof Leaflet> {
  const [{ default: L }] = await Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')]);
  return L;
}

export function addTiles(L: typeof Leaflet, map: Leaflet.Map, onTilesFailed: () => void): void {
  const source = leafletTiles();
  const tiles = L.tileLayer(source.url, {
    attribution: source.attribution,
    ...source.options,
  }).addTo(map);
  let errors = 0;
  tiles.on('tileerror', () => {
    errors += 1;
    if (errors === 4) onTilesFailed();
  });
}

/** Zone outlines take `chart-1..8` by zone order (D9). Literal classes, so Tailwind sees them. */
export const ZONE_CLASSES = [
  'stroke-chart-1 fill-chart-1 text-chart-1',
  'stroke-chart-2 fill-chart-2 text-chart-2',
  'stroke-chart-3 fill-chart-3 text-chart-3',
  'stroke-chart-4 fill-chart-4 text-chart-4',
  'stroke-chart-5 fill-chart-5 text-chart-5',
  'stroke-chart-6 fill-chart-6 text-chart-6',
  'stroke-chart-7 fill-chart-7 text-chart-7',
  'stroke-chart-8 fill-chart-8 text-chart-8',
] as const;

export const zoneClass = (index: number) => ZONE_CLASSES[index % ZONE_CLASSES.length]!;

/** Swatch backgrounds for the zone rows, same order. */
export const ZONE_SWATCHES = [
  'bg-chart-1',
  'bg-chart-2',
  'bg-chart-3',
  'bg-chart-4',
  'bg-chart-5',
  'bg-chart-6',
  'bg-chart-7',
  'bg-chart-8',
] as const;

export const zoneSwatch = (index: number) => ZONE_SWATCHES[index % ZONE_SWATCHES.length]!;

/** The outlet pin (a quiet store marker). */
export function outletIcon(L: typeof Leaflet, label: string): Leaflet.DivIcon {
  return L.divIcon({
    className: '',
    html: `<span role="img" aria-label="${label.replace(/"/g, '&quot;')}" class="flex size-8 items-center justify-center rounded-full border-2 border-background bg-foreground text-background shadow-md"><svg viewBox="0 0 24 24" class="size-4" fill="currentColor" aria-hidden="true"><path d="M4 10h16v10H4zM3 4h18l1 5H2z"/></svg></span>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  });
}

export const INDIA = { lat: 22.5, lng: 79 } as const;
