import { afterEach, describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '@ocopus/i18n/runtime';
import { NAV_GROUPS, NAV_ITEMS } from '@ocopus/domain/browser';
import { localeCookie } from './keys';
import { accountItemShort, navGroupLabel, navItemLabel, roleName } from './labels';

afterEach(() => overwriteGetLocale(() => 'en'));

describe('domain labels', () => {
  it('English keeps the domain’s own words', () => {
    overwriteGetLocale(() => 'en');
    for (const item of NAV_ITEMS) expect(navItemLabel(item, 'restaurant')).toBe(item.label);
    for (const group of NAV_GROUPS) expect(navGroupLabel(group, 'restaurant')).toBe(group.label);
  });

  it('every nav item and group has Hindi and Marathi words', () => {
    for (const locale of ['hi', 'mr'] as const) {
      overwriteGetLocale(() => locale);
      for (const item of NAV_ITEMS) {
        // Acronyms stay as they are; everything else is translated.
        if (['POS', 'GST'].includes(item.label)) continue;
        expect(navItemLabel(item, 'restaurant'), item.id).not.toBe(item.label);
      }
      for (const group of NAV_GROUPS)
        expect(navGroupLabel(group, 'restaurant'), group.id).not.toBe(group.label);
    }
  });

  it('uses staff vocabulary', () => {
    overwriteGetLocale(() => 'mr');
    expect(navItemLabel({ id: 'orders', label: 'Orders' }, 'restaurant')).toBe('ऑर्डर');
    expect(roleName('manager', 'Manager')).toBe('मॅनेजर');
    expect(accountItemShort({ href: '/dashboard', label: 'Businesses', short: 'Home' })).toBe(
      'होम',
    );
  });

  it('an unknown id keeps the English label', () => {
    overwriteGetLocale(() => 'hi');
    expect(navItemLabel({ id: 'something-new', label: 'Something new' }, 'restaurant')).toBe(
      'Something new',
    );
    expect(roleName('super_admin', 'Super Admin')).toBe('Super Admin');
  });
});

describe('vertical nouns in the nav (I18N-1)', () => {
  it('names the catalog group and item per vertical', () => {
    overwriteGetLocale(() => 'en');
    const group = { id: 'catalog', label: 'Menu & stock' };
    const item = { id: 'menu', label: 'Menu' };
    expect(navGroupLabel(group, 'restaurant')).toBe('Menu & stock');
    expect(navGroupLabel(group, 'services')).toBe('Services & stock');
    expect(navGroupLabel(group, 'retail')).toBe('Products & stock');
    expect(navGroupLabel(group, 'default')).toBe('Catalog & stock');
    expect(navItemLabel(item, 'restaurant')).toBe('Menu');
    expect(navItemLabel(item, 'services')).toBe('Services');
    expect(navItemLabel(item, 'retail')).toBe('Products');
    expect(navItemLabel(item, 'default')).toBe('Catalog');
  });

  it('keeps the restaurant words in Hindi and Marathi', () => {
    overwriteGetLocale(() => 'hi');
    expect(navGroupLabel({ id: 'catalog', label: 'Menu & stock' }, 'restaurant')).toBe(
      'मेन्यू और स्टॉक',
    );
    expect(navItemLabel({ id: 'menu', label: 'Menu' }, 'restaurant')).toBe('मेन्यू');
    overwriteGetLocale(() => 'mr');
    expect(navItemLabel({ id: 'menu', label: 'Menu' }, 'services')).toBe('सर्व्हिस');
  });

  it('leaves other nav words alone', () => {
    overwriteGetLocale(() => 'en');
    expect(navItemLabel({ id: 'orders', label: 'Appointments' }, 'services')).toBe('Appointments');
    expect(navGroupLabel({ id: 'finance', label: 'Finance' }, 'retail')).toBe('Finance');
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
