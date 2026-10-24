import { describe, expect, it } from 'vitest';
import { BUSINESS_TYPES, requiresKitchenByDefault } from '../src/business-types';

describe('requiresKitchenByDefault (CAT-3, foundations plan §9 Q15)', () => {
  it('is true for food businesses', () => {
    for (const t of ['restaurant', 'cafe', 'bar', 'food_truck']) {
      expect(requiresKitchenByDefault(t)).toBe(true);
    }
  });

  it('is false for every other type', () => {
    const food = new Set(['restaurant', 'cafe', 'bar', 'food_truck']);
    for (const t of Object.values(BUSINESS_TYPES).filter((x) => !food.has(x))) {
      expect(requiresKitchenByDefault(t)).toBe(false);
    }
  });

  it('keeps the old default (true) for a missing or unknown type', () => {
    expect(requiresKitchenByDefault(null)).toBe(true);
    expect(requiresKitchenByDefault(undefined)).toBe(true);
    expect(requiresKitchenByDefault('hotel')).toBe(true);
    expect(requiresKitchenByDefault('SALON')).toBe(false);
  });
});
