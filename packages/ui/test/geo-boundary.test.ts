/**
 * India's boundary as the Survey of India depicts it (docs/legal/india-map-boundary.md).
 * Guards the shipped assets: a replaced or re-simplified file that drops
 * Gilgit-Baltistan, Aksai Chin or any part of India fails here.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INDIA_STATES } from '../src/charts/geo/regions';
import {
  parseGeo,
  regionContains,
  type GeoMapName,
  type LonLat,
} from '../src/charts/options/geo-shape';

const load = (name: GeoMapName) =>
  parseGeo(
    name,
    JSON.parse(readFileSync(resolve(__dirname, `../src/charts/geo/data/${name}.json`), 'utf8')),
  );
const states = load('india-states');
const districts = load('india-districts');
const world = load('world');

/** Places India's external boundary must hold, and the state or UT holding each. */
const INSIDE: [string, LonLat, string][] = [
  ['Gilgit (Gilgit-Baltistan)', [74.31, 35.92], 'IN-LA'],
  ['Skardu', [75.63, 35.3], 'IN-LA'],
  ['Hunza', [74.66, 36.32], 'IN-LA'],
  ['Shaksgam valley', [76.6, 36.0], 'IN-LA'],
  ['Aksai Chin', [79.5, 35.2], 'IN-LA'],
  ['Siachen glacier', [77.1, 35.4], 'IN-LA'],
  ['Muzaffarabad', [73.47, 34.37], 'IN-JK'],
  ['Mirpur', [73.75, 33.15], 'IN-JK'],
  ['Tawang', [91.86, 27.59], 'IN-AR'],
  ['Kibithu', [96.99, 28.28], 'IN-AR'],
  ['Kavaratti', [72.64, 10.57], 'IN-LD'],
  ['Port Blair', [92.73, 11.62], 'IN-AN'],
  ['Chandigarh', [76.78, 30.73], 'IN-CH'],
  ['Silvassa', [73.02, 20.27], 'IN-DH'],
  ['Puducherry', [79.82, 11.93], 'IN-PY'],
];
/** Places just beyond it. */
const OUTSIDE: [string, LonLat][] = [
  ['Islamabad', [73.05, 33.68]],
  ['Lahore', [74.34, 31.55]],
  ['Lhasa', [91.11, 29.65]],
  ['Hotan', [79.92, 37.11]],
  ['Kathmandu', [85.32, 27.72]],
  ['Dhaka', [90.41, 23.81]],
];

const inIndia = (p: LonLat) => states.regions.some((r) => regionContains(r, p));

describe('India boundary (Survey of India)', () => {
  it('has every state and union territory (2019 J&K/Ladakh, 2020 DNH&DD)', () => {
    const ids = states.regions.filter((r) => !r.undetermined).map((r) => r.id);
    expect(new Set(ids)).toEqual(new Set(INDIA_STATES.map((s) => s.id)));
    expect(ids).not.toContain('IN-DN');
    expect(ids).not.toContain('IN-DD');
  });

  it.each(INSIDE)('%s is inside India, in its state or UT', (_, p, state) => {
    expect(inIndia(p)).toBe(true);
    expect(
      states.regions.find((r) => r.id === state) &&
        regionContains(
          states.regions.find((r) => r.id === state)!,
          p,
        ),
    ).toBe(true);
    expect(world.regions.some((r) => r.id === 'IN' && regionContains(r, p))).toBe(true);
    expect(districts.regions.some((r) => regionContains(r, p))).toBe(true);
  });

  it.each(INSIDE)('%s is in no other country on the world map', (_, p) => {
    expect(
      world.regions.filter((r) => r.id !== 'IN' && regionContains(r, p)).map((r) => r.id),
    ).toEqual([]);
  });

  it.each(OUTSIDE)('%s is outside India', (_, p) => {
    expect(inIndia(p)).toBe(false);
    expect(world.regions.some((r) => r.id === 'IN' && regionContains(r, p))).toBe(false);
  });

  it('gives every district an LGD code, except the two PoK districts LGD lists none for', () => {
    const coded = districts.regions.filter((r) => !r.undetermined && !/^\d+$/.test(r.id));
    expect(coded.map((r) => r.id).sort()).toEqual(['IN-JK-MIRPUR', 'IN-JK-MUZAFFARABAD']);
    expect(districts.regions.filter((r) => !r.undetermined).length).toBeGreaterThan(720);
  });
});
