import { describe, expect, it } from 'vitest';
import manifest from '../generated/capabilities.json';
import {
  DENOMINATION_SETS,
  denominationTotalMinor,
  denominationsFor,
  drawerNoteRequired,
  drawerVarianceNoteThreshold,
  getRolePermissions,
  PERMISSIONS,
  USER_ROLES,
  canDecideExpense,
  expensePendingApprover,
} from '../src';

type Route = { method: string; path: string; roles: string[] | null };
const routes = (manifest as { routes: Route[] }).routes;

describe('ACCOUNTANT is read-only plus exports (D3, BE-FIN-17)', () => {
  it('no default permission grants a write the API refuses', () => {
    const perms = getRolePermissions(USER_ROLES.ACCOUNTANT);
    for (const p of [
      PERMISSIONS.BILLING.PROCESS_PAYMENT,
      PERMISSIONS.BILLING.REFUND,
      PERMISSIONS.EXPENSE.CREATE,
      PERMISSIONS.EXPENSE.APPROVE,
      PERMISSIONS.EXPENSE.REJECT,
    ]) {
      expect(perms).not.toContain(p);
    }
    expect(perms).toContain(PERMISSIONS.BILLING.VIEW_REPORTS);
    expect(perms).toContain(PERMISSIONS.EXPENSE.READ);
  });

  it('no write route on payments, the drawer or expenses lists ACCOUNTANT', () => {
    const writes = routes.filter(
      (r) =>
        r.method !== 'GET' &&
        /\/business\/:businessId\/(payments|cash-drawer|expenses)(\/|$)/.test(r.path),
    );
    expect(writes.length).toBeGreaterThan(5);
    for (const r of writes) {
      expect({ route: `${r.method} ${r.path}`, accountant: r.roles?.includes('accountant') ?? true })
        .toEqual({ route: `${r.method} ${r.path}`, accountant: false });
    }
  });

  it('ACCOUNTANT downloads the payments and expenses exports and reads the summary', () => {
    for (const path of ['payments/export', 'expenses/export', 'payments/summary']) {
      const r = routes.find(
        (x) => x.method === 'GET' && x.path === `/api/v1/business/:businessId/${path}`,
      );
      expect(r?.roles).toContain('accountant');
      expect(r?.roles).not.toContain('staff');
    }
  });
});

describe('denominations', () => {
  it('INR has notes ₹500–₹10 and coins ₹10–₹1, keyed apart', () => {
    const inr = denominationsFor('inr')!;
    expect(inr.map((d) => d.key)).toEqual([
      'note_500',
      'note_200',
      'note_100',
      'note_50',
      'note_20',
      'note_10',
      'coin_10',
      'coin_5',
      'coin_2',
      'coin_1',
    ]);
    expect(new Set(inr.map((d) => d.key)).size).toBe(inr.length);
  });

  it('a currency without a set has no count mode', () => {
    expect(denominationsFor('JPY')).toBeNull();
    expect(denominationsFor(undefined)).toBeNull();
  });

  it('sums a count in minor units', () => {
    expect(
      denominationTotalMinor({ note_500: 3, coin_2: 2, unknown: 9 }, DENOMINATION_SETS.INR!),
    ).toBe(150_400);
  });
});

describe('variance note threshold (D6)', () => {
  it('is ₹100 for INR and needs a note at exactly the threshold', () => {
    expect(drawerVarianceNoteThreshold('INR')).toBe(100);
    expect(drawerNoteRequired(-100, 'INR')).toBe(true);
    expect(drawerNoteRequired(99.99, 'INR')).toBe(false);
    expect(drawerNoteRequired(0, 'INR')).toBe(false);
  });
});

describe('expense approvers (D8, amended 2026-10-09)', () => {
  it('owners approve their own; a manager waits for an owner; staff for anyone above', () => {
    expect(expensePendingApprover('restaurant_owner')).toBeNull();
    expect(expensePendingApprover('franchise_owner')).toBeNull();
    expect(expensePendingApprover('super_admin')).toBeNull();
    expect(expensePendingApprover('manager')).toBe('owner');
    expect(expensePendingApprover('staff')).toBe('manager_or_owner');
    expect(expensePendingApprover(undefined)).toBe('manager_or_owner');
  });

  it('only owners decide on an owner-pending expense; accountants never decide', () => {
    expect(canDecideExpense('manager', 'owner')).toBe(false);
    expect(canDecideExpense('restaurant_owner', 'owner')).toBe(true);
    expect(canDecideExpense('manager', 'manager_or_owner')).toBe(true);
    expect(canDecideExpense('accountant', 'manager_or_owner')).toBe(false);
    expect(canDecideExpense('staff', 'manager_or_owner')).toBe(false);
  });
});
