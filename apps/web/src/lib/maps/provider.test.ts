import { describe, expect, it } from 'vitest';
import { parsePublicEnv } from '$lib/env-schema';
import { OSM_PUBLIC_TILES, leafletTiles, mapboxSetup } from './provider';

const TOKEN = 'pk.eyJ1IjoibHVuYSJ9.abc-DEF_123';

describe('map provider (MAP-1)', () => {
  it('stays on Leaflet + the configured tiles with no token', () => {
    const env = parsePublicEnv({});
    expect(mapboxSetup(env)).toBeNull();
    expect(leafletTiles(env).url).toBe(OSM_PUBLIC_TILES);
  });

  it('uses Mapbox with a token, and never OpenStreetMap’s public tiles', () => {
    const env = parsePublicEnv({ PUBLIC_MAPBOX_TOKEN: TOKEN });
    expect(mapboxSetup(env)).toEqual({ token: TOKEN, style: '' });
    const tiles = leafletTiles(env);
    expect(tiles.url).toMatch(/^https:\/\/api\.mapbox\.com\//);
    expect(tiles.url).not.toContain('openstreetmap.org');
    expect(tiles.options).toMatchObject({ tileSize: 512, zoomOffset: -1 });
  });

  it('keeps an explicitly configured tile host for the Leaflet maps', () => {
    const url = 'https://tiles.example.in/{z}/{x}/{y}.png';
    const env = parsePublicEnv({ PUBLIC_MAPBOX_TOKEN: TOKEN, PUBLIC_MAP_TILE_URL: url });
    expect(leafletTiles(env).url).toBe(url);
  });

  it('refuses a secret token and a non-style URL', () => {
    expect(() => parsePublicEnv({ PUBLIC_MAPBOX_TOKEN: 'sk.eyJ1IjoibHVuYSJ9.secret' })).toThrow();
    expect(() => parsePublicEnv({ PUBLIC_MAPBOX_STYLE: 'ftp://nope' })).toThrow();
    expect(parsePublicEnv({ PUBLIC_MAPBOX_STYLE: 'mapbox://styles/luna/abc' }).PUBLIC_MAPBOX_STYLE).toBe(
      'mapbox://styles/luna/abc',
    );
  });
});
