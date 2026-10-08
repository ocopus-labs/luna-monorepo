// Role gates on the expense routes (finance-brief §3, D3, D8, BE-FIN-29), read
// off the real controller's metadata with the service mocked.
jest.mock('./expense.service', () => ({
  ExpenseService: class ExpenseService {},
}));

import 'reflect-metadata';
import { ExpenseController } from './expense.controller';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

const rolesOf = (handler: keyof ExpenseController): string[] | undefined => {
  const fn = ExpenseController.prototype[handler] as unknown as object;
  for (const key of Reflect.getMetadataKeys(fn)) {
    const v = Reflect.getMetadata(key, fn);
    if (
      Array.isArray(v) &&
      v.some((r) => Object.values(USER_ROLES).includes(r))
    ) {
      return v;
    }
  }
  return undefined;
};

const WRITES: (keyof ExpenseController)[] = [
  'create',
  'update',
  'updateRecurrence',
  'approve',
  'reject',
  'markAsPaid',
  'delete',
  'createCategory',
  'updateCategory',
  'deleteCategory',
];

describe('ExpenseController role gates', () => {
  it('ACCOUNTANT is on no write route (D3)', () => {
    for (const h of WRITES) {
      expect({ h, roles: rolesOf(h) }).toEqual({
        h,
        roles: expect.not.arrayContaining([USER_ROLES.ACCOUNTANT]),
      });
    }
  });

  it('ACCOUNTANT may export; STAFF may not', () => {
    const roles = rolesOf('exportExpenses');
    expect(roles).toEqual(expect.arrayContaining([USER_ROLES.ACCOUNTANT]));
    expect(roles).not.toContain(USER_ROLES.STAFF);
  });

  it('STAFF may add but not edit, approve or reject', () => {
    expect(rolesOf('create')).toContain(USER_ROLES.STAFF);
    for (const h of ['update', 'approve', 'reject', 'getPending'] as const) {
      expect(rolesOf(h)).not.toContain(USER_ROLES.STAFF);
    }
  });

  it('mark paid and delete are owners only; SUPER_ADMIN on every write (BE-FIN-29)', () => {
    for (const h of ['markAsPaid', 'delete', 'deleteCategory'] as const) {
      expect(rolesOf(h)).not.toContain(USER_ROLES.MANAGER);
    }
    for (const h of WRITES) {
      expect(rolesOf(h)).toContain(USER_ROLES.SUPER_ADMIN);
    }
  });

  it('reads carry no role list (every member of the feature)', () => {
    for (const h of [
      'findAll',
      'getSummary',
      'findById',
      'findAllCategories',
    ] as const) {
      expect(rolesOf(h)).toBeUndefined();
    }
  });
});
