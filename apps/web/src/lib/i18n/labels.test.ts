import { afterEach, describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '@ocopus/i18n/runtime';
import { NAV_GROUPS, NAV_ITEMS } from '@ocopus/domain/browser';
import { localeCookie } from './keys';
import { accountItemShort, navGroupLabel, navItemLabel, roleName } from './labels';

afterEach(() => overwriteGetLocale(() => 'en'));

describe('domain labels', () => {
  it('English keeps the domain’s own words', () => {
    overwriteGetLocale(() => 'en');
    for (const item of NAV_ITEMS) expect(navItemLabel(item)).toBe(item.label);
    for (const group of NAV_GROUPS) expect(navGroupLabel(group)).toBe(group.label);
  });

  it('every nav item and group has Hindi and Marathi words', () => {
    for (const locale of ['hi', 'mr'] as const) {
      overwriteGetLocale(() => locale);
      for (const item of NAV_ITEMS) {
        // Acronyms stay as they are; everything else is translated.
        if (['POS', 'GST'].includes(item.label)) continue;
        expect(navItemLabel(item), item.id).not.toBe(item.label);
      }
      for (const group of NAV_GROUPS) expect(navGroupLabel(group), group.id).not.toBe(group.label);
    }
  });

  it('uses staff vocabulary', () => {
    overwriteGetLocale(() => 'mr');
    expect(navItemLabel({ id: 'orders', label: 'Orders' })).toBe('ऑर्डर');
    expect(roleName('manager', 'Manager')).toBe('मॅनेजर');
    expect(accountItemShort({ href: '/dashboard', label: 'Businesses', short: 'Home' })).toBe(
      'होम',
    );
  });

  it('an unknown id keeps the English label', () => {
    overwriteGetLocale(() => 'hi');
    expect(navItemLabel({ id: 'something-new', label: 'Something new' })).toBe('Something new');
    expect(roleName('super_admin', 'Super Admin')).toBe('Super Admin');
  });
});

describe('localeCookie', () => {
  it('is a year-long, Lax, path-wide cookie the server reads', () => {
    expect(localeCookie('mr', true)).toBe(
      'ocopus-locale=mr; Path=/; Max-Age=31536000; SameSite=Lax; Secure',
    );
    expect(localeCookie('en', false)).not.toContain('Secure');
  });
});
