import type { Map as MapboxMap } from 'mapbox-gl';
import { getContext, setContext } from 'svelte';
import type { MapboxModule } from './engine';

/**
 * The live map for the primitives drawn inside a `MapView` (`MapMarker`,
 * `RouteLine`, `ZoneLayer`). They render only once the map is ready, so
 * `map` and `gl` are set when they mount. `dark` follows the page theme so
 * layers can re-read token colours.
 */
export interface MapContext {
  readonly map: MapboxMap;
  readonly gl: MapboxModule;
  readonly dark: boolean;
  /** The element the primitives' text equivalents and token probes live in. */
  readonly host: HTMLElement;
}

const KEY = Symbol('ocopus-map');

export function setMapContext(ctx: MapContext): void {
  setContext(KEY, ctx);
}

export function getMapContext(): MapContext {
  const ctx = getContext<MapContext | undefined>(KEY);
  if (!ctx) throw new Error('Map primitives go inside a MapView');
  return ctx;
}

/** Unique ids for sources and layers, so two primitives never collide. */
let seq = 0;
export const layerId = (kind: string) => `ocopus-${kind}-${++seq}`;

export type MapTone =
  | 'primary'
  | 'success'
  | 'warning'
  | 'destructive'
  | 'info'
  | 'foreground'
  | 'muted-foreground'
  | 'background';

/**
 * A token as a colour Mapbox GL can paint (`rgba(…)`): computed values are
 * `oklch(…)`, which GL's colour parser doesn't take, so the colour goes
 * through a 1×1 canvas (as the charts' theme does).
 */
export function tokenColor(host: HTMLElement, tone: MapTone): string {
  const probe = document.createElement('span');
  probe.style.display = 'none';
  probe.style.color = `var(--${tone})`;
  host.appendChild(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  if (/^rgba?\(/.test(computed)) return computed;
  const px = document.createElement('canvas');
  px.width = px.height = 1;
  const ctx = px.getContext('2d', { willReadFrequently: true });
  if (!ctx) return computed || 'rgb(0,0,0)';
  ctx.fillStyle = '#000';
  ctx.fillStyle = computed;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgba(${r},${g},${b},${+((a ?? 255) / 255).toFixed(3)})`;
}

/** A circle of `radiusM` metres around a point, as a GeoJSON ring (64 sides). */
export function circleRing(
  center: { lat: number; lng: number },
  radiusM: number,
  sides = 64,
): [number, number][] {
  const ring: [number, number][] = [];
  const dLat = radiusM / 111_320;
  const dLng = radiusM / (111_320 * Math.max(Math.cos((center.lat * Math.PI) / 180), 1e-6));
  for (let i = 0; i <= sides; i++) {
    const t = (i / sides) * 2 * Math.PI;
    ring.push([center.lng + dLng * Math.cos(t), center.lat + dLat * Math.sin(t)]);
  }
  return ring;
}
