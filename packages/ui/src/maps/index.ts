/**
 * Maps (maps-plan, MAP-1 + MAP-2): Mapbox GL JS behind one host, `MapView`,
 * and the shared location parts on top of it. A separate entry
 * (`@ocopus/ui/maps`), and the engine is a lazy chunk fetched only when a
 * map is about to draw.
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
// MAP-2: search, pin picking, the location field, previews, primitives.
export { default as PlaceSearch } from './PlaceSearch.svelte';
export { default as PinPicker, type PinAddress, type PinSettle } from './PinPicker.svelte';
export { default as LocationField } from './LocationField.svelte';
export { default as StaticMap } from './StaticMap.svelte';
export { default as MapMarker } from './MapMarker.svelte';
export { default as RouteLine } from './RouteLine.svelte';
export { default as ZoneLayer } from './ZoneLayer.svelte';
export { circleRing, tokenColor, type MapTone } from './context';
export {
  SearchSession,
  addressOf,
  createPlaceClient,
  createReverseGeocoder,
  normaliseState,
  placeLine,
  reverseKey,
  sessionToken,
  type Fetcher,
  type GeocodedAddress,
  type LocationSource,
  type Place,
  type PlaceClient,
  type PlaceSuggestion,
  type ReverseGeocoder,
  type SearchBias,
} from './geocode';
// MAP-5: the tracker's route (Directions) and the geometry to judge it.
export {
  ROUTE_PROFILE,
  directionsUrl,
  fetchRoute,
  metresBetween,
  nearestOnPath,
  parseRoute,
  pathFrom,
  pathLength,
  type Route,
} from './directions';
export {
  ADDRESS_PARTS,
  addressLine,
  emptyAddress,
  emptyLocation,
  prefill,
  shapeAddress,
  type AddressFields,
  type AddressPart,
  type FillMode,
  type LocationValue,
} from './location';
export {
  RECENT_MAX,
  clearRecent,
  memoryRecentStore,
  readRecent,
  rememberRecent,
  type RecentPlace,
  type RecentStore,
} from './recent';
export {
  locateDevice,
  locateFailureMessage,
  setLocateGate,
  type LocateFailure,
  type LocateGate,
  type LocateResult,
} from './locate';
export type { MapboxModule } from './engine';
/** Mapbox GL types for callers (the engine itself stays a lazy chunk). */
export type { Map as MapboxMap, Marker as MapboxMarker, MapMouseEvent } from 'mapbox-gl';
