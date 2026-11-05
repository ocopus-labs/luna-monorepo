import { vi } from 'vitest';

/**
 * A stand-in for Mapbox GL JS (jsdom has no WebGL): enough of `Map` and
 * `Marker` for MapView, PinPicker and the primitives, recording what they do.
 */
type Handler = (...args: unknown[]) => void;

export class FakeMap {
  static instances: FakeMap[] = [];
  options: Record<string, unknown>;
  handlers = new Map<string, Set<Handler>>();
  canvas = document.createElement('canvas');
  center = { lat: 0, lng: 0 };
  zoom = 0;
  sources = new Map<string, unknown>();
  layers = new Map<string, Record<string, unknown>>();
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
  on(name: string, fn: Handler) {
    if (!this.handlers.has(name)) this.handlers.set(name, new Set());
    this.handlers.get(name)!.add(fn);
    return this;
  }
  once(name: string, fn: Handler) {
    return this.on(name, fn);
  }
  off(name: string, fn: Handler) {
    this.handlers.get(name)?.delete(fn);
    return this;
  }
  fire(name: string, ...args: unknown[]) {
    for (const fn of this.handlers.get(name) ?? []) fn(...args);
  }
  /** The person moved the map here. */
  pan(lat: number, lng: number) {
    this.center = { lat, lng };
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
  addSource(id: string, s: unknown) {
    if (this.sources.has(id)) throw new Error(`source ${id} exists`);
    this.sources.set(id, { ...(s as object), setData: vi.fn() });
  }
  getSource(id: string) {
    return this.sources.get(id);
  }
  removeSource(id: string) {
    this.sources.delete(id);
  }
  addLayer(l: Record<string, unknown>) {
    if (this.layers.has(l.id as string)) throw new Error(`layer ${String(l.id)} exists`);
    this.layers.set(l.id as string, l);
  }
  getLayer(id: string) {
    return this.layers.get(id);
  }
  removeLayer(id: string) {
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
