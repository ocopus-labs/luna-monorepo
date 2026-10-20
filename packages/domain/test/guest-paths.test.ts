import { describe, expect, it } from 'vitest';
import {
  GUEST_BUSINESS_PAGES,
  GUEST_RESERVED_SEGMENTS,
  RESERVED_BUSINESS_SLUGS,
  isReservedBusinessSlug,
  isReservedTableNumber,
} from '../src/index';

describe('guest path words (consumer-pages-plan v2 §5.3)', () => {
  it('reserves the customer app prefixes and the short links', () => {
    for (const s of ['t', 'track', 'b', 'r', 'w', 'account', 'hub', 'booking', 'rider', 'waitlist', 'api', '_app']) {
      expect(GUEST_RESERVED_SEGMENTS).toContain(s);
    }
  });

  it('every reserved segment is a reserved business slug, plus the Luna words', () => {
    for (const s of GUEST_RESERVED_SEGMENTS) expect(RESERVED_BUSINESS_SLUGS).toContain(s);
    for (const s of ['help', 'login', 'signin', 'app', 'admin', 'luna', 'support', 'static']) {
      expect(isReservedBusinessSlug(s)).toBe(true);
    }
  });

  it('matches slugs case-insensitively and leaves real slugs alone', () => {
    expect(isReservedBusinessSlug('Account')).toBe(true);
    expect(isReservedBusinessSlug(' admin ')).toBe(true);
    expect(isReservedBusinessSlug('apla-adda')).toBe(false);
    expect(isReservedBusinessSlug('account-1')).toBe(false);
    expect(isReservedBusinessSlug('menu')).toBe(false);
  });

  it('business page words: the v2 set, and table numbers that would collide', () => {
    expect([...GUEST_BUSINESS_PAGES].sort()).toEqual(
      ['account', 'book', 'cart', 'checkout', 'home', 'i', 'menu', 'order', 'reviews'].sort(),
    );
    expect(isReservedTableNumber('menu')).toBe(true);
    expect(isReservedTableNumber('Checkout')).toBe(true);
    expect(isReservedTableNumber('i')).toBe(true);
    expect(isReservedTableNumber('T1')).toBe(false);
    expect(isReservedTableNumber('12')).toBe(false);
    expect(isReservedTableNumber('Patio 3')).toBe(false);
  });
});
