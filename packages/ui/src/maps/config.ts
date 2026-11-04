/**
 * Mapbox settings every map shares (maps-plan §3, MAP-1). Pure, so
 * `test/maps.test.ts` pins the legal and cost rules:
 *
 * - **India's boundary**: every live map is created with `worldview: 'IN'`
 *   (Mapbox's boundary filter for India's official position; see
 *   `docs/legal/india-map-boundary.md`).
 * - **Static previews** use Mapbox's classic styles, which can't take a
 *   worldview, so a preview is only drawn at street zooms where no national
 *   boundary is in frame (`STATIC_MIN_ZOOM`); below that the caller shows a
 *   placeholder instead.
 * - Only a public `pk.` token is ever accepted in the browser.
 */

/** India's official position on disputed boundaries (Mapbox worldview code). */
export const MAP_WORLDVIEW = 'IN';

/** Map labels' language. */
export const MAP_LANGUAGE = 'en';

/** Mapbox Standard: the default style until a Luna style exists in Mapbox Studio. */
export const MAPBOX_STANDARD_STYLE = 'mapbox://styles/mapbox/standard';

/** Classic styles for the Static Images API (Standard can't be rendered there). */
const STATIC_STYLES = { light: 'mapbox/light-v11', dark: 'mapbox/dark-v11' } as const;

/**
 * The lowest zoom a static preview is drawn at. At 12 a 1280 px preview spans
 * about 12 km: a city district, never a national boundary.
 */
export const STATIC_MIN_ZOOM = 12;

/** The Static Images API's largest side, in CSS pixels (it serves @2x). */
const STATIC_MAX_SIDE = 1280;

export interface LatLng {
  lat: number;
  lng: number;
}

/** A public token (`pk.…`), or null: a secret `sk.` token must never reach a browser. */
export function publicToken(raw: string | null | undefined): string | null {
  const token = (raw ?? '').trim();
  return /^pk\.[\w-]+\.[\w-]+$/.test(token) ? token : null;
}

/** The style to load: the configured override, else Mapbox Standard. */
export function mapStyle(override?: string | null): string {
  const style = (override ?? '').trim();
  return style || MAPBOX_STANDARD_STYLE;
}

/**
 * The Standard style's basemap settings for our look: the light preset
 * follows our theme, the `faded` theme keeps the basemap quiet under our
 * pins, and 3D buildings and landmarks stay off (calmer, and lighter on the
 * tablet's GPU). A custom style that imports Standard as `basemap` takes the
 * same settings; one that doesn't ignores them.
 */
export function basemapConfig(dark: boolean): Record<string, Record<string, string | boolean>> {
  return {
    basemap: {
      lightPreset: dark ? 'night' : 'day',
      theme: 'faded',
      show3dObjects: false,
    },
  };
}

/** Is the page in dark mode (`.dark` on `<html>`, from the theme bootstrap)? */
export function pageIsDark(root: Element | null = globalThis.document?.documentElement ?? null): boolean {
  return !!root?.classList.contains('dark');
}

export function prefersReducedMotion(): boolean {
  return !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export interface StaticMapRequest {
  token: string;
  center: LatLng;
  zoom: number;
  /** The box, in CSS pixels; capped at the API's 1280 px. */
  width: number;
  height: number;
  dark: boolean;
}

/**
 * A Static Images API URL for a preview (one image request, no map load), or
 * null when the zoom is below `STATIC_MIN_ZOOM` or the box is empty. Served
 * at @2x for sharp hi-DPI screens; Mapbox's attribution and logo stay on.
 */
export function staticMapUrl(req: StaticMapRequest): string | null {
  if (req.zoom < STATIC_MIN_ZOOM) return null;
  const width = Math.min(Math.round(req.width), STATIC_MAX_SIDE);
  const height = Math.min(Math.round(req.height), STATIC_MAX_SIDE);
  if (width < 1 || height < 1) return null;
  const style = req.dark ? STATIC_STYLES.dark : STATIC_STYLES.light;
  const at = `${round6(req.center.lng)},${round6(req.center.lat)},${Math.round(req.zoom * 100) / 100}`;
  const params = new URLSearchParams({ access_token: req.token, attribution: 'true', logo: 'true' });
  return `https://api.mapbox.com/styles/v1/${style}/static/${at}/${width}x${height}@2x?${params}`;
}

/**
 * Leaflet raster tiles from Mapbox, for the map surfaces still on Leaflet
 * (MAP-4..6 move them to GL JS). Used instead of OpenStreetMap's public
 * tiles whenever a token is set. 512 px tiles with `zoomOffset: -1`.
 */
export function mapboxRasterTiles(token: string): { url: string; attribution: string } {
  return {
    url: `https://api.mapbox.com/styles/v1/mapbox/streets-v12/tiles/512/{z}/{x}/{y}@2x?access_token=${encodeURIComponent(token)}`,
    attribution:
      '© <a href="https://www.mapbox.com/about/maps/">Mapbox</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  };
}

/** The origins a Mapbox map talks to, for a CSP `connect-src`. */
export const MAPBOX_CONNECT_ORIGINS = ['https://api.mapbox.com', 'https://events.mapbox.com'] as const;
