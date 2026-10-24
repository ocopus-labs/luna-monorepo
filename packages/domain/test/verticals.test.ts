import { describe, expect, it } from 'vitest';
import {
  BUSINESS_TYPES,
  BUSINESS_TYPE_VERTICALS,
  VERTICALS,
  verticalOf,
} from '../src';

describe('verticals', () => {
  it('maps every business type to a vertical', () => {
    for (const type of Object.values(BUSINESS_TYPES)) {
      expect(VERTICALS).toContain(BUSINESS_TYPE_VERTICALS[type]);
    }
    expect(Object.keys(BUSINESS_TYPE_VERTICALS).sort()).toEqual(
      Object.values(BUSINESS_TYPES).sort(),
    );
  });

  it('groups the food types as restaurant', () => {
    for (const type of ['restaurant', 'cafe', 'bar', 'food_truck']) {
      expect(verticalOf(type)).toBe('restaurant');
    }
  });

  it('groups appointment businesses as services and keeps retail apart', () => {
    expect(verticalOf('salon')).toBe('services');
    expect(verticalOf('spa')).toBe('services');
    expect(verticalOf('clinic')).toBe('services');
    expect(verticalOf('retail')).toBe('retail');
    expect(verticalOf('gym')).toBe('default');
    expect(verticalOf('other')).toBe('default');
  });

  it('reads an unknown or missing type as default, never restaurant', () => {
    expect(verticalOf('bakery')).toBe('default');
    expect(verticalOf(undefined)).toBe('default');
    expect(verticalOf(null)).toBe('default');
    expect(verticalOf('')).toBe('default');
    expect(verticalOf('toString')).toBe('default');
  });
});
