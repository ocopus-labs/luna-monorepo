import { vi } from 'vitest';

/**
 * A stand-in for Mapbox GL JS (jsdom has no WebGL): enough of `Map` and
 * `Marker` for MapView, PinPicker and the primitives, recording what they do.
 */
type Handler = (...args: unknown[]) => void;
/** A map event name ('load', 'moveend', 'error', 'click'). */
type MapEvent = 'load' | 'moveend' | 'error' | 'click' | (string & {});
/** A source or layer id. */
type GeoId = `ocopus-${string}` | (string & {});
interface Point {
  lat: number;
  lng: number;
}

export class FakeMap {
  static instances: FakeMap[] = [];
  options: Record<string, unknown>;
  handlers = new Map<MapEvent, Set<Handler>>();
  canvas = document.createElement('canvas');
  center = { lat: 0, lng: 0 };
  zoom = 0;
  sources = new Map<GeoId, unknown>();
  layers = new Map<GeoId, Record<string, unknown>>();
  touchZoomRotate = { disableRotation: vi.fn() };
  keyboard = { disableRotation: vi.fn(), enable: vi.fn(), disable: vi.fn() };
  setConfigProperty = vi.fn();
  setPaintProperty = vi.fn();
  remove = vi.fn();
  constructor(options: Record<string, unknown>) {
    this.options = options;
    const c = options.center as [number, number];
    this.center = { lng: c[0], lat: c[1] };
    this.zoom = options.zoom as number;
    (options.container as HTMLElement).append(this.canvas);
    FakeMap.instances.push(this);
  }
  on(name: MapEvent, fn: Handler) {
    if (!this.handlers.has(name)) this.handlers.set(name, new Set());
    this.handlers.get(name)!.add(fn);
    return this;
  }
  once(name: MapEvent, fn: Handler) {
    return this.on(name, fn);
  }
  off(name: MapEvent, fn: Handler) {
    this.handlers.get(name)?.delete(fn);
    return this;
  }
  fire(name: MapEvent, ...args: unknown[]) {
    for (const fn of this.handlers.get(name) ?? []) fn(...args);
  }
  /** The person moved the map here. */
  pan(to: Point) {
    this.center = { lat: to.lat, lng: to.lng };
    this.fire('moveend');
  }
  addControl() {
    return this;
  }
  getCanvas() {
    return this.canvas;
  }
  getCanvasContainer() {
    return this.canvas.parentElement!;
  }
  getCenter() {
    return this.center;
  }
  getZoom() {
    return this.zoom;
  }
  jumpTo = vi.fn((t: { center: [number, number]; zoom: number }) => {
    this.center = { lng: t.center[0], lat: t.center[1] };
    this.zoom = t.zoom;
    this.fire('moveend');
  });
  easeTo = vi.fn((t: { center: [number, number]; zoom: number }) => this.jumpTo(t));
  addSource(id: GeoId, s: unknown) {
    if (this.sources.has(id)) throw new Error(`source ${id} exists`);
    this.sources.set(id, { ...(s as object), setData: vi.fn() });
  }
  getSource(id: GeoId) {
    return this.sources.get(id);
  }
  removeSource(id: GeoId) {
    this.sources.delete(id);
  }
  addLayer(l: Record<string, unknown>) {
    if (this.layers.has(l.id as GeoId)) throw new Error(`layer ${String(l.id)} exists`);
    this.layers.set(l.id as GeoId, l);
  }
  getLayer(id: GeoId) {
    return this.layers.get(id);
  }
  removeLayer(id: GeoId) {
    this.layers.delete(id);
  }
}

export class FakeMarker {
  static instances: FakeMarker[] = [];
  element: HTMLElement;
  at: [number, number] = [0, 0];
  remove = vi.fn();
  constructor(o: { element: HTMLElement }) {
    this.element = o.element;
    FakeMarker.instances.push(this);
  }
  setLngLat(at: [number, number]) {
    this.at = at;
    return this;
  }
  addTo(map: FakeMap) {
    map.getCanvasContainer().append(this.element);
    return this;
  }
  on() {
    return this;
  }
}

export const fakeMapbox = () => ({
  Map: FakeMap,
  Marker: FakeMarker,
  NavigationControl: class {},
});

export function resetFakes() {
  FakeMap.instances.length = 0;
  FakeMarker.instances.length = 0;
}
