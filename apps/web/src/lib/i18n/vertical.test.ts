import { describe, expect, it, vi } from 'vitest';
import { BUSINESS_TYPES, VERTICALS } from '@ocopus/domain/browser';
import { NOUN_KINDS, noun } from '@ocopus/i18n/nouns';

const state = vi.hoisted(() => ({ page: { data: {} as unknown } }));
vi.mock('$app/state', () => state);
const { businessVertical, verticalFrom } = await import('./vertical');

describe('business vertical (I18N-1)', () => {
  it('reads the tenant layout context', () => {
    expect(verticalFrom({ context: { business: { type: 'restaurant' } } })).toBe('restaurant');
    expect(verticalFrom({ context: { business: { type: 'cafe' } } })).toBe('restaurant');
    expect(verticalFrom({ context: { business: { type: 'salon' } } })).toBe('services');
    expect(verticalFrom({ context: { business: { type: 'retail' } } })).toBe('retail');
    expect(verticalFrom({ context: { business: { type: 'gym' } } })).toBe('default');
    expect(verticalFrom({ context: { business: { type: 'bakery' } } })).toBe('default');
  });

  it('is restaurant outside a business (the words every screen used before)', () => {
    expect(verticalFrom(undefined)).toBe('restaurant');
    expect(verticalFrom({})).toBe('restaurant');
    expect(verticalFrom({ context: null })).toBe('restaurant');
    expect(verticalFrom({ context: { business: {} } })).toBe('restaurant');
  });

  it('follows the current page', () => {
    state.page.data = { context: { business: { type: 'spa' } } };
    expect(businessVertical()).toBe('services');
    state.page.data = {};
    expect(businessVertical()).toBe('restaurant');
  });

  it('every business type has a word for every noun', () => {
    for (const type of Object.values(BUSINESS_TYPES)) {
      const vertical = verticalFrom({ context: { business: { type } } });
      expect(VERTICALS).toContain(vertical);
      for (const kind of NOUN_KINDS) expect(noun(kind, vertical).length).toBeGreaterThan(0);
    }
  });
});
