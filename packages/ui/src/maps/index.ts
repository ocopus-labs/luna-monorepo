/**
 * Maps (maps-plan, MAP-1): Mapbox GL JS behind one host, `MapView`. A
 * separate entry (`@ocopus/ui/maps`), and the engine is a lazy chunk fetched
 * only when a map is about to draw.
 */
export { default as MapView, type MapPhase, type MapStart } from './MapView.svelte';
export {
  MAP_LANGUAGE,
  MAP_WORLDVIEW,
  MAPBOX_CONNECT_ORIGINS,
  MAPBOX_STANDARD_STYLE,
  STATIC_MIN_ZOOM,
  basemapConfig,
  mapStyle,
  mapboxRasterTiles,
  pageIsDark,
  prefersReducedMotion,
  publicToken,
  staticMapUrl,
  type LatLng,
  type StaticMapRequest,
} from './config';
export { moveMap } from './create-map';
export { default as MapPin } from './MapPin.svelte';
export { pinElement } from './markers';
export type { MapboxModule } from './engine';
/** Mapbox GL types for callers (the engine itself stays a lazy chunk). */
export type { Map as MapboxMap, Marker as MapboxMarker, MapMouseEvent } from 'mapbox-gl';
