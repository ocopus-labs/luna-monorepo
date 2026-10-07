import { describe, expect, it } from 'vitest';
import {
  ASSIGNABLE_ROLES,
  INDIAN_PINCODE_PATTERN,
  LAUNCH_CONFIG,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  USER_ROLES,
  getEffectivePermissions,
  getRoleRank,
  isDeferredFeature,
  isErrorCode,
  isLaunchBusinessType,
  isOwnerRole,
  mapFranchiseRoleToBusinessRole,
  planSlugToTier,
} from '../src';

describe('getEffectivePermissions (PRD 00 §2.3 R6, R7)', () => {
  const manager = ROLE_PERMISSIONS[USER_ROLES.MANAGER];

  it('falls back to role defaults for an empty or missing list', () => {
    expect(getEffectivePermissions('manager', [])).toEqual(manager);
    expect(getEffectivePermissions('manager', null)).toEqual(manager);
  });

  it('intersects a stored list with the role defaults', () => {
    expect(
      getEffectivePermissions('manager', [
        PERMISSIONS.CATALOG.READ,
        PERMISSIONS.PLATFORM.MANAGE_BILLING,
      ]),
    ).toEqual([PERMISSIONS.CATALOG.READ]);
  });

  it('ignores a stored list on an owner role', () => {
    expect(getEffectivePermissions('restaurant_owner', ['catalog:read'])).toEqual(
      ROLE_PERMISSIONS.restaurant_owner,
    );
  });

  it('grants nothing to an unknown role (fail closed)', () => {
    expect(getEffectivePermissions('owner', ['catalog:read'])).toEqual([]);
    expect(getRoleRank('owner')).toBe(0);
  });
});

describe('role helpers', () => {
  it('ranks per PRD 00 §2.1', () => {
    expect(
      ['super_admin', 'franchise_owner', 'restaurant_owner', 'manager', 'accountant', 'staff'].map(
        getRoleRank,
      ),
    ).toEqual([6, 5, 4, 3, 2, 2]);
  });

  it('has no business viewer role (removed 2026-10-07)', () => {
    expect(Object.values(USER_ROLES)).not.toContain('viewer');
    expect(ASSIGNABLE_ROLES).not.toContain('viewer');
    expect(getRoleRank('viewer')).toBe(0);
    expect(getEffectivePermissions('viewer')).toEqual([]);
  });

  it('owner roles', () => {
    expect(isOwnerRole('franchise_owner')).toBe(true);
    expect(isOwnerRole('manager')).toBe(false);
  });

  it('maps franchise roles to business roles (R3)', () => {
    expect(mapFranchiseRoleToBusinessRole('franchise_owner')).toBe('franchise_owner');
    // Non-owner franchise roles get no implicit location access.
    expect(mapFranchiseRoleToBusinessRole('viewer')).toBeNull();
    expect(mapFranchiseRoleToBusinessRole('manager')).toBeNull();
    expect(mapFranchiseRoleToBusinessRole('anything')).toBeNull();
  });
});

describe('tiers, launch config and error codes', () => {
  it('maps plan slugs to tiers, unknown → FREE', () => {
    expect(planSlugToTier('pro')).toBe('PRO');
    expect(planSlugToTier('gold')).toBe('FREE');
    expect(planSlugToTier(undefined)).toBe('FREE');
  });

  it('launch: restaurant-only, appointments deferred', () => {
    expect(isLaunchBusinessType('cafe')).toBe(true);
    expect(isLaunchBusinessType('salon')).toBe(false);
    expect(isDeferredFeature('appointments')).toBe(true);
    expect(isDeferredFeature('tables')).toBe(false);
    expect(
      isDeferredFeature('appointments', { ...LAUNCH_CONFIG, deferredFeatures: [] }),
    ).toBe(false);
  });

  it('validates Indian PIN codes', () => {
    expect(INDIAN_PINCODE_PATTERN.test('560001')).toBe(true);
    expect(INDIAN_PINCODE_PATTERN.test('12345')).toBe(false);
    expect(INDIAN_PINCODE_PATTERN.test('060001')).toBe(false);
  });

  it('recognises registered error codes only', () => {
    expect(isErrorCode('FEATURE_DISABLED')).toBe(true);
    expect(isErrorCode('toString')).toBe(false);
    expect(isErrorCode('NOPE')).toBe(false);
  });
});
