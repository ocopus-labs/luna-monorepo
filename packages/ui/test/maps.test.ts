import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAP_WORLDVIEW,
  MAPBOX_STANDARD_STYLE,
  STATIC_MIN_ZOOM,
  basemapConfig,
  mapStyle,
  mapboxRasterTiles,
  publicToken,
  staticMapUrl,
} from '../src/maps/config';
import MapView from '../src/maps/MapView.svelte';
import { expectAccessible } from './axe';

// A stand-in for Mapbox GL JS (jsdom has no WebGL): records the options.
const made: Array<Record<string, unknown>> = [];
class FakeMap {
  handlers = new Map<string, () => void>();
  canvas = document.createElement('canvas');
  touchZoomRotate = { disableRotation: vi.fn() };
  keyboard = { disableRotation: vi.fn() };
  setConfigProperty = vi.fn();
  constructor(options: Record<string, unknown>) {
    made.push(options);
    (options.container as HTMLElement).append(this.canvas);
  }
  on(name: string, fn: () => void) {
    this.handlers.set(name, fn);
    return this;
  }
  once(name: string, fn: () => void) {
    return this.on(name, fn);
  }
  fire(name: string) {
    this.handlers.get(name)?.();
  }
  addControl() {
    return this;
  }
  getCanvas() {
    return this.canvas;
  }
  getZoom() {
    return 16;
  }
  jumpTo = vi.fn();
  easeTo = vi.fn();
  remove = vi.fn();
}
const instances: FakeMap[] = [];
vi.mock('../src/maps/engine', () => ({
  loadMapbox: vi.fn(async () => ({
    Map: class extends FakeMap {
      constructor(o: Record<string, unknown>) {
        super(o);
        instances.push(this);
      }
    },
    NavigationControl: class {},
  })),
}));

const TOKEN = 'pk.eyJ1IjoibHVuYSJ9.abc-DEF_123';
const PUNE = { lat: 18.5204, lng: 73.8567 };

describe('maps config (MAP-1)', () => {
  it('accepts only a public pk. token', () => {
    expect(publicToken(` ${TOKEN} `)).toBe(TOKEN);
    expect(publicToken('sk.eyJ1IjoibHVuYSJ9.secret')).toBeNull();
    expect(publicToken('')).toBeNull();
    expect(publicToken(undefined)).toBeNull();
  });

  it('uses India’s worldview and Mapbox Standard unless overridden', () => {
    expect(MAP_WORLDVIEW).toBe('IN');
    expect(mapStyle('')).toBe(MAPBOX_STANDARD_STYLE);
    expect(mapStyle(' mapbox://styles/luna/abc ')).toBe('mapbox://styles/luna/abc');
  });

  it('follows the theme with the Standard light preset, quiet and flat', () => {
    expect(basemapConfig(false).basemap).toEqual({ lightPreset: 'day', theme: 'faded', show3dObjects: false });
    expect(basemapConfig(true).basemap?.lightPreset).toBe('night');
  });

  it('never draws a static preview at a zoom that could show a national boundary', () => {
    const req = { token: TOKEN, center: PUNE, width: 600, height: 300, dark: false };
    expect(staticMapUrl({ ...req, zoom: STATIC_MIN_ZOOM - 0.5 })).toBeNull();
    expect(staticMapUrl({ ...req, zoom: 16, width: 0 })).toBeNull();
    const url = staticMapUrl({ ...req, zoom: 16 })!;
    expect(url).toContain('/styles/v1/mapbox/light-v11/static/73.8567,18.5204,16/600x300@2x?');
    expect(url).toContain('attribution=true');
    expect(url).toContain('logo=true');
  });

  it('caps the preview at the API’s 1280 px and darkens with the page', () => {
    const url = staticMapUrl({ token: TOKEN, center: PUNE, zoom: 15, width: 1900, height: 400, dark: true })!;
    expect(url).toContain('/mapbox/dark-v11/');
    expect(url).toContain('/1280x400@2x');
  });

  it('gives the Leaflet surfaces Mapbox tiles with Mapbox and OSM credited', () => {
    const tiles = mapboxRasterTiles(TOKEN);
    expect(tiles.url).toMatch(/^https:\/\/api\.mapbox\.com\/.+\{z\}\/\{x\}\/\{y\}@2x\?access_token=pk\./);
    expect(tiles.attribution).toContain('Mapbox');
    expect(tiles.attribution).toContain('OpenStreetMap');
  });
});

describe('MapView', () => {
  beforeEach(() => {
    made.length = 0;
    instances.length = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads nothing until asked, showing a preview and a Show map button', async () => {
    render(MapView, { token: TOKEN, center: PUNE, zoom: 16, label: 'Outlet location', start: 'interaction' });
    expect(screen.getByRole('button', { name: 'Show map' })).toBeInTheDocument();
    expect(made).toHaveLength(0);
    await expectAccessible();
  });

  it('draws with India’s worldview, no telemetry and labelled controls once asked', async () => {
    const onReady = vi.fn();
    const { container } = render(MapView, {
      token: TOKEN,
      center: PUNE,
      zoom: 16,
      label: 'Outlet location',
      description: 'Pin at 18.5204, 73.8567',
      start: 'interaction',
      onReady,
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Show map' }));
    await waitFor(() => expect(made).toHaveLength(1));
    expect(made[0]).toMatchObject({
      worldview: 'IN',
      language: 'en',
      accessToken: TOKEN,
      style: MAPBOX_STANDARD_STYLE,
      center: [PUNE.lng, PUNE.lat],
      dragRotate: false,
      attributionControl: true,
      performanceMetricsCollection: false,
      respectPrefersReducedMotion: true,
    });
    expect((made[0]!.locale as Record<string, string>)['NavigationControl.ZoomIn']).toBe('Zoom in');
    expect((made[0]!.locale as Record<string, string>)['Map.Title']).toBe('Outlet location');
    instances[0]!.fire('load');
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
    expect(container.querySelector('[data-map]')).toHaveAttribute('data-phase', 'ready');
    expect(instances[0]!.canvas.getAttribute('aria-describedby')).toBeTruthy();
    await expectAccessible();
  });

  it('says the map is unavailable, with Retry, when the style fails to load', async () => {
    render(MapView, { token: TOKEN, center: PUNE, zoom: 16, label: 'Map', start: 'interaction' });
    await fireEvent.click(screen.getByRole('button', { name: 'Show map' }));
    await waitFor(() => expect(instances).toHaveLength(1));
    instances[0]!.fire('error');
    expect(await screen.findByText('The map isn’t loading right now.')).toBeInTheDocument();
    expect(instances[0]!.remove).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('refuses a secret token without loading anything', async () => {
    render(MapView, { token: 'sk.eyJ1IjoibHVuYSJ9.secret', center: PUNE, zoom: 16, label: 'Map' });
    expect(await screen.findByText('The map isn’t loading right now.')).toBeInTheDocument();
    expect(made).toHaveLength(0);
  });

  it('says the map needs a connection when offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    render(MapView, { token: TOKEN, center: PUNE, zoom: 16, label: 'Map' });
    expect(await screen.findByText('The map needs an internet connection.')).toBeInTheDocument();
    expect(made).toHaveLength(0);
  });
});

describe('pinElement', () => {
  it('leaves the element Mapbox positions free of our positioning classes', async () => {
    const { pinElement } = await import('../src/maps/markers');
    const el = pinElement();
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.className).not.toMatch(/\b(relative|absolute)\b/);
    expect(el.firstElementChild?.className).toMatch(/\brelative\b/);
  });
});
