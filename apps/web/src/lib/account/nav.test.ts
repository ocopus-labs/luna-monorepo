import { describe, expect, it } from 'vitest';
import { MAX_BOTTOM_NAV_ITEMS } from '@ocopus/ui';
import { ACCOUNT_NAV, accountNav, activeAccountHref, bottomNavItems } from './nav';

describe('account nav (FND-FR-118/119 in the account shell)', () => {
  it('marks the page you are on, with the result page under billing', () => {
    expect(activeAccountHref('/dashboard')).toBe('/dashboard');
    expect(activeAccountHref('/dashboard/')).toBe('/dashboard');
    expect(activeAccountHref('/dashboard/security')).toBe('/dashboard/security');
    expect(activeAccountHref('/dashboard/subscriptions/result')).toBe('/dashboard/billing');
    expect(activeAccountHref('/dashboard/unknown')).toBeNull();
  });

  it('fills at most three bottom slots, each one a sidebar item', () => {
    const slots = bottomNavItems();
    const all = ACCOUNT_NAV.flatMap((g) => g.items.map((i) => i.href));
    expect(slots.length).toBeLessThanOrEqual(MAX_BOTTOM_NAV_ITEMS);
    for (const slot of slots) expect(all).toContain(slot.href);
  });

  it('drops Billing for someone who owns no business (QA DSH-7)', () => {
    const hrefs = (owns: boolean) =>
      accountNav('user', false, owns).flatMap((g) => g.items.map((i) => i.href));
    expect(hrefs(true)).toContain('/dashboard/billing');
    expect(hrefs(false)).not.toContain('/dashboard/billing');
    expect(bottomNavItems(false).map((i) => i.href)).toEqual([
      '/dashboard',
      '/dashboard/settings',
      '/dashboard/notifications',
    ]);
    expect(bottomNavItems(false).length).toBeLessThanOrEqual(MAX_BOTTOM_NAV_ITEMS);
  });
});
