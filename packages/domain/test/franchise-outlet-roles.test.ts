import { describe, expect, it } from 'vitest';
import {
  FRANCHISE_ROLES,
  franchiseRoleAtOutlet,
  mapFranchiseRoleToBusinessRole,
} from '../src/roles';

/**
 * RX-34 membership mapping (franchise-plan §4): what a franchise role is at
 * one outlet, by the outlet's relation and HQ access and (area managers) its
 * outlet scope.
 */
describe('franchiseRoleAtOutlet (RX-34)', () => {
  const company = { relation: 'company', hqAccess: 'manager' };
  const franchiseeManager = { relation: 'franchisee', hqAccess: 'manager' };
  const franchiseeConsole = { relation: 'franchisee', hqAccess: 'console' };

  it.each([
    // role, outlet, in area scope, expected
    ['franchise_owner', company, false, 'franchise_owner'],
    ['franchise_owner', franchiseeManager, false, 'manager'],
    ['franchise_owner', franchiseeConsole, false, null],
    ['area_manager', company, true, 'manager'],
    ['area_manager', company, false, null],
    ['area_manager', franchiseeManager, true, 'manager'],
    ['area_manager', franchiseeManager, false, null],
    ['area_manager', franchiseeConsole, true, null],
    ['viewer', company, true, null],
    ['viewer', franchiseeManager, true, null],
    ['manager', company, true, null],
    ['staff', company, true, null],
  ] as const)('%s at %o (scoped %s) → %s', (role, outlet, inAreaScope, want) => {
    expect(franchiseRoleAtOutlet(role, { ...outlet, inAreaScope })).toBe(want);
  });

  it('never gives HQ an owner role at a franchisee outlet', () => {
    for (const role of FRANCHISE_ROLES) {
      for (const hqAccess of ['manager', 'console', null]) {
        expect(
          franchiseRoleAtOutlet(role, {
            relation: 'franchisee',
            hqAccess,
            inAreaScope: true,
          }),
        ).not.toBe('franchise_owner');
      }
    }
  });

  it('fails closed on missing columns: NULL relation reads as company, NULL hq_access at a franchisee as console', () => {
    expect(
      franchiseRoleAtOutlet('franchise_owner', {
        relation: null,
        hqAccess: null,
      }),
    ).toBe('franchise_owner');
    expect(
      franchiseRoleAtOutlet('franchise_owner', {
        relation: 'franchisee',
        hqAccess: null,
      }),
    ).toBeNull();
  });

  it('the company-outlet shorthand agrees with the full mapping for owners and viewers', () => {
    for (const role of ['franchise_owner', 'viewer', 'manager']) {
      expect(mapFranchiseRoleToBusinessRole(role)).toBe(
        franchiseRoleAtOutlet(role, { relation: 'company', hqAccess: 'manager' }),
      );
    }
  });

  it('area_manager is a franchise role', () => {
    expect(FRANCHISE_ROLES).toContain('area_manager');
  });
});
