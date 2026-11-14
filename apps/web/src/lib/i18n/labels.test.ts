import { afterEach, describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '@ocopus/i18n/runtime';
import { NAV_GROUPS, NAV_ITEMS } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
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

describe('owner label by business (CQ-17a)', () => {
  it('names the owner by the business type, café included', () => {
    overwriteGetLocale(() => 'en');
    expect(roleName('restaurant_owner', 'Restaurant Owner', 'restaurant')).toBe('Restaurant Owner');
    expect(roleName('restaurant_owner', 'Restaurant Owner', 'cafe')).toBe('Café Owner');
    expect(roleName('restaurant_owner', 'Restaurant Owner', 'retail')).toBe('Store Owner');
    expect(roleName('restaurant_owner', 'Restaurant Owner', 'salon')).toBe('Salon Owner');
    expect(roleName('restaurant_owner', 'Restaurant Owner', 'other')).toBe('Owner');
  });

  it('the brand owner at a company store is that store’s owner, not Franchise Owner (VE-8)', () => {
    overwriteGetLocale(() => 'en');
    expect(roleName('franchise_owner', 'Franchise Owner', 'retail')).toBe('Store Owner');
    expect(roleName('franchise_owner', 'Franchise Owner', 'cafe')).toBe('Café Owner');
  });

  it('HQ at a franchisee outlet and other roles keep their own names', () => {
    overwriteGetLocale(() => 'en');
    // HQ at a franchisee outlet is MANAGER (`franchiseRoleAtOutlet`).
    expect(roleName('manager', 'Manager', 'retail')).toBe('Manager');
    expect(roleName('staff', 'Staff', 'cafe')).toBe('Staff');
    // Outside a business (an invite) the role keeps its own name.
    expect(roleName('franchise_owner', 'Franchise Owner')).toBe('Franchise Owner');
    expect(roleName('restaurant_owner', 'Restaurant Owner')).toBe('Restaurant Owner');
  });

  it('in Hindi and Marathi too', () => {
    overwriteGetLocale(() => 'hi');
    expect(roleName('restaurant_owner', 'Restaurant Owner', 'cafe')).toBe('कैफ़े मालिक');
    overwriteGetLocale(() => 'mr');
    expect(roleName('franchise_owner', 'Franchise Owner', 'retail')).toBe('स्टोअर मालक');
  });
});

describe('counts read right (CQ-17a)', () => {
  it('one share, two shares', () => {
    overwriteGetLocale(() => 'en');
    expect(m.pay_split_paid_so_far({ count: 1 })).toBe('1 share paid so far');
    expect(m.pay_split_paid_so_far({ count: 2 })).toBe('2 shares paid so far');
  });

  it('"See all" names the other outlets it counts (VE-20)', () => {
    overwriteGetLocale(() => 'en');
    expect(m.dash_outlets_see_all({ count: '2' })).toBe('See the other 2 outlets');
  });
});

describe('till action words by vertical (CQ-17a, V-8)', () => {
  it('a shop starts a sale; food keeps orders', () => {
    overwriteGetLocale(() => 'en');
    expect(m.pos_new_order({ vertical: 'restaurant' })).toBe('New order');
    expect(m.pos_new_order({ vertical: 'retail' })).toBe('New sale');
    expect(m.dash_take_order({ vertical: 'restaurant' })).toBe('Take an order');
    expect(m.dash_take_order({ vertical: 'retail' })).toBe('Start a sale');
    expect(m.pos_ticket_clear_order({ vertical: 'retail' })).toBe('Clear sale');
    expect(m.pos_clear_order_title({ vertical: 'retail' })).toBe('Clear this sale?');
    expect(m.pos_clear_order_title({ vertical: 'restaurant' })).toBe('Clear this order?');
  });

  it('in Hindi and Marathi too', () => {
    overwriteGetLocale(() => 'hi');
    expect(m.pos_new_order({ vertical: 'retail' })).toBe('नई बिक्री');
    expect(m.pos_new_order({ vertical: 'restaurant' })).toBe('नया ऑर्डर');
    overwriteGetLocale(() => 'mr');
    expect(m.dash_take_order({ vertical: 'retail' })).toBe('विक्री सुरू करा');
    expect(m.dash_take_order({ vertical: 'restaurant' })).toBe('ऑर्डर घ्या');
  });
});
