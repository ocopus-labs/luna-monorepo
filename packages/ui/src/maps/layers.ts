import type { GeoJSONSource, Map as MapboxMap } from 'mapbox-gl';

/**
 * GeoJSON source + layers for the primitives (`RouteLine`, `ZoneLayer`),
 * drawn in the Standard style's `middle` slot (above roads, under labels).
 * Removing is safe after the map itself is gone (a retry, a teardown).
 */
export type LayerSpec = Parameters<MapboxMap['addLayer']>[0];
/** GeoJSON data as Mapbox's GeoJSON source takes it. */
export type GeoData = Parameters<GeoJSONSource['setData']>[0];

export function addGeoLayers(
  map: MapboxMap,
  sourceId: string,
  data: GeoData,
  layers: LayerSpec[],
): void {
  map.addSource(sourceId, { type: 'geojson', data });
  for (const layer of layers) map.addLayer({ slot: 'middle', ...layer } as LayerSpec);
}

export function setGeoData(map: MapboxMap, sourceId: string, data: GeoData): void {
  (map.getSource(sourceId) as GeoJSONSource | undefined)?.setData(data);
}

export function setPaint(map: MapboxMap, layerId: string, paint: Record<string, unknown>): void {
  if (!map.getLayer(layerId)) return;
  for (const [k, v] of Object.entries(paint)) map.setPaintProperty(layerId, k as never, v as never);
}

export function removeGeoLayers(map: MapboxMap, sourceId: string, layerIds: string[]): void {
  try {
    for (const id of layerIds) if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(sourceId)) map.removeSource(sourceId);
  } catch {
    // The map was removed first: its layers went with it.
  }
}
