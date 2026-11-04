import type { Map as MapboxMap } from 'mapbox-gl';
import { m } from '@ocopus/i18n/messages';
import {
  MAP_LANGUAGE,
  MAP_WORLDVIEW,
  basemapConfig,
  mapStyle,
  prefersReducedMotion,
  type LatLng,
} from './config';
import type { MapboxModule } from './engine';

export interface CreateMapOptions {
  container: HTMLElement;
  token: string;
  style?: string | null;
  center: LatLng;
  zoom: number;
  dark: boolean;
  /** The map's accessible name (the canvas's `aria-label`). */
  label: string;
  keyboard: boolean;
  scrollZoom: boolean;
  controls: boolean;
}

/** Mapbox's own control words, in the page's language. */
function controlLocale(label: string) {
  return {
    'AttributionControl.ToggleAttribution': m.ui_map_attribution(),
    'FullscreenControl.Enter': m.ui_map_fullscreen(),
    'FullscreenControl.Exit': m.ui_map_fullscreen_exit(),
    'GeolocateControl.FindMyLocation': m.ui_map_find_me(),
    'GeolocateControl.LocationNotAvailable': m.ui_map_location_unavailable(),
    'LogoControl.Title': m.ui_map_logo(),
    'Map.Title': label,
    'NavigationControl.ResetBearing': m.ui_map_reset_north(),
    'NavigationControl.ZoomIn': m.ui_map_zoom_in(),
    'NavigationControl.ZoomOut': m.ui_map_zoom_out(),
    'ScrollZoomBlocker.CtrlMessage': m.ui_map_scroll_ctrl(),
    'ScrollZoomBlocker.CmdMessage': m.ui_map_scroll_cmd(),
    'TouchPanBlocker.Message': m.ui_map_two_fingers(),
  };
}

/**
 * One Mapbox map with our rules: India's worldview, our basemap settings,
 * flat (no rotate or pitch), no Mapbox performance telemetry, reduced motion
 * respected, attribution and logo kept, labelled zoom buttons.
 */
export function createMap(gl: MapboxModule, o: CreateMapOptions): MapboxMap {
  const map = new gl.Map({
    container: o.container,
    accessToken: o.token,
    style: mapStyle(o.style),
    config: basemapConfig(o.dark),
    worldview: MAP_WORLDVIEW,
    // Place names in English, not each country's own script (Urdu, Chinese
    // beside our hi/mr UI); localised labels are a MAP-2 question.
    language: MAP_LANGUAGE,
    center: [o.center.lng, o.center.lat],
    zoom: o.zoom,
    keyboard: o.keyboard,
    scrollZoom: o.scrollZoom,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    attributionControl: true,
    respectPrefersReducedMotion: true,
    performanceMetricsCollection: false,
    locale: controlLocale(o.label),
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  if (o.controls) map.addControl(new gl.NavigationControl({ showCompass: false }), 'top-right');
  return map;
}

/** Follow the page's light/dark theme without reloading the style. */
export function applyTheme(map: MapboxMap, dark: boolean): void {
  const { lightPreset } = basemapConfig(dark).basemap!;
  try {
    map.setConfigProperty('basemap', 'lightPreset', lightPreset as string);
  } catch {
    // A custom style without the Standard basemap import has no preset.
  }
}

/** Move to a point: a jump with reduced motion, else a short ease. */
export function moveMap(map: MapboxMap, center: LatLng, zoom?: number): void {
  const target = { center: [center.lng, center.lat] as [number, number], zoom: zoom ?? map.getZoom() };
  if (prefersReducedMotion()) map.jumpTo(target);
  else map.easeTo({ ...target, duration: 250 });
}
