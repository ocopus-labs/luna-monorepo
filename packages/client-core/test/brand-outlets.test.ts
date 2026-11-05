import { describe, expect, it } from 'vitest';
import { distanceKm, formatKm, parseGuestOutlets, parseStoreHome, rankOutlets } from '../src';

/** MAP-4 "Outlets near you": parse, distance on the device, and the order. */

const PUNE = { lat: 18.5204, lng: 73.8567 };

describe('parseGuestOutlets', () => {
  it('keeps the public parts and drops broken rows', () => {
    const r = parseGuestOutlets({
      brand: { name: 'Chai Point' },
      outlets: [
        { slug: 'camp', name: 'Camp', city: 'Pune', pin: PUNE, current: true },
        { slug: 'baner', name: 'Baner', city: null, pin: { lat: 'x', lng: 1 } },
        { slug: '', name: 'No slug' },
        null,
      ],
    });
    expect(r.brand).toEqual({ name: 'Chai Point' });
    expect(r.outlets).toEqual([
      { slug: 'camp', name: 'Camp', city: 'Pune', pin: PUNE, current: true },
      { slug: 'baner', name: 'Baner', city: null, pin: null, current: false },
    ]);
    expect(parseGuestOutlets(null)).toEqual({ brand: null, outlets: [] });
  });

  it('the home carries the brand only when the API names one', () => {
    expect(parseStoreHome({ brand: { name: 'Chai Point' } }).brand).toEqual({ name: 'Chai Point' });
    expect(parseStoreHome({ brand: null }).brand).toBeNull();
    expect(parseStoreHome({}).brand).toBeNull();
  });
});

describe('rankOutlets', () => {
  const outlets = [
    { slug: 'here', name: 'Here', city: null, pin: PUNE, current: true },
    { slug: 'mumbai', name: 'Andheri', city: 'Mumbai', pin: { lat: 19.1136, lng: 72.8697 }, current: false },
    { slug: 'baner', name: 'Baner', city: 'Pune', pin: { lat: 18.559, lng: 73.7868 }, current: false },
    { slug: 'nopin', name: 'Aundh', city: 'Pune', pin: null, current: false },
  ];

  it('nearest first, pinless last, never the current outlet', () => {
    expect(rankOutlets(outlets, PUNE).map((o) => o.slug)).toEqual(['baner', 'mumbai', 'nopin']);
    const baner = rankOutlets(outlets, PUNE)[0]!;
    expect(baner.km).toBeGreaterThan(8);
    expect(baner.km).toBeLessThan(9);
  });

  it('without a point: by name, no distances', () => {
    const r = rankOutlets(outlets, null);
    expect(r.map((o) => o.slug)).toEqual(['mumbai', 'nopin', 'baner']);
    expect(r.every((o) => o.km === null)).toBe(true);
  });

  it('distance and its words', () => {
    expect(distanceKm(PUNE, PUNE)).toBe(0);
    expect(Math.round(distanceKm(PUNE, { lat: 19.076, lng: 72.8777 }))).toBe(120);
    expect(formatKm(0.012)).toBe('50 m');
    expect(formatKm(0.84)).toBe('850 m');
    expect(formatKm(2.44)).toBe('2.4 km');
    expect(formatKm(38.4)).toBe('38 km');
  });
});
