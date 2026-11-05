import { describe, expect, it, vi } from 'vitest';
import {
  ROUTE_PROFILE,
  directionsUrl,
  fetchRoute,
  metresBetween,
  nearestOnPath,
  parseRoute,
  pathFrom,
  pathLength,
} from '../src/maps/directions';

/** MAP-5: the tracker's Directions client and route geometry. */

const A = { lat: 12.9352, lng: 77.6245 };
const B = { lat: 12.941, lng: 77.63 };
const TOKEN = 'pk.eyJ1IjoibHVuYSJ9.test';

describe('directionsUrl', () => {
  it('sends two coordinates and fixed options only', () => {
    const url = new URL(directionsUrl(TOKEN, A, B));
    expect(url.origin).toBe('https://api.mapbox.com');
    expect(url.pathname).toBe(`/directions/v5/mapbox/${ROUTE_PROFILE}/77.6245,12.9352;77.63,12.941`);
    expect([...url.searchParams.keys()].sort()).toEqual(
      ['access_token', 'alternatives', 'geometries', 'overview', 'steps'].sort(),
    );
    expect(url.searchParams.get('geometries')).toBe('geojson');
    expect(url.searchParams.get('steps')).toBe('false');
  });
});

describe('parseRoute', () => {
  const ok = {
    code: 'Ok',
    routes: [
      {
        distance: 1200,
        duration: 300,
        geometry: { type: 'LineString', coordinates: [[77.6245, 12.9352], [77.627, 12.938], [77.63, 12.941]] },
      },
    ],
  };

  it('reads the first route', () => {
    expect(parseRoute(ok)).toEqual({
      path: [A, { lat: 12.938, lng: 77.627 }, B],
      distanceM: 1200,
      durationS: 300,
    });
  });

  it('is null for no route, a bad code or a broken line', () => {
    expect(parseRoute({ code: 'NoRoute', routes: [] })).toBeNull();
    expect(parseRoute({ code: 'Ok', routes: [] })).toBeNull();
    expect(parseRoute({ code: 'Ok', routes: [{ distance: 1, duration: 1, geometry: { coordinates: [[1, 2]] } }] })).toBeNull();
    expect(parseRoute({ code: 'Ok', routes: [{ distance: 'x', duration: 1, geometry: ok.routes[0]!.geometry }] })).toBeNull();
    expect(parseRoute(null)).toBeNull();
  });
});

describe('fetchRoute', () => {
  it('returns the route, and null on an HTTP error or a network failure (no retry)', async () => {
    const body = {
      code: 'Ok',
      routes: [{ distance: 10, duration: 5, geometry: { coordinates: [[A.lng, A.lat], [B.lng, B.lat]] } }],
    };
    const good = vi.fn(async () => new Response(JSON.stringify(body)));
    expect((await fetchRoute(TOKEN, A, B, { fetcher: good }))?.distanceM).toBe(10);
    expect(good).toHaveBeenCalledTimes(1);

    const bad = vi.fn(async () => new Response('{}', { status: 401 }));
    expect(await fetchRoute(TOKEN, A, B, { fetcher: bad })).toBeNull();
    const down = vi.fn(async () => {
      throw new TypeError('offline');
    });
    expect(await fetchRoute(TOKEN, A, B, { fetcher: down })).toBeNull();
    expect(down).toHaveBeenCalledTimes(1);
  });
});

describe('geometry', () => {
  // About 1.1 km due north, in two legs.
  const path = [
    { lat: 12.93, lng: 77.62 },
    { lat: 12.935, lng: 77.62 },
    { lat: 12.94, lng: 77.62 },
  ];

  it('measures metres', () => {
    expect(metresBetween(path[0]!, path[2]!)).toBeCloseTo(1112, -1);
    expect(pathLength(path)).toBeCloseTo(1112, -1);
  });

  it('finds how far off and how far along a point is', () => {
    const near = nearestOnPath({ lat: 12.9375, lng: 77.621 }, path);
    expect(near.off).toBeCloseTo(108, -1);
    expect(near.along).toBeCloseTo(834, -1);
    expect(near.index).toBe(1);
    expect(nearestOnPath(A, []).off).toBe(Number.POSITIVE_INFINITY);
  });

  it('keeps what is left of the path from the point on', () => {
    const at = { lat: 12.9375, lng: 77.62 };
    expect(pathFrom(at, path)).toEqual([at, path[2]]);
    expect(pathFrom(at, [B])).toEqual([at, B]);
  });
});
