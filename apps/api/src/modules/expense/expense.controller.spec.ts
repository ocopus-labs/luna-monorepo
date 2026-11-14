// Role gates on the expense routes (finance-brief §3, D3, D8, BE-FIN-29), read
// off the real controller's metadata with the service mocked.
jest.mock('./expense.service', () => ({
  ExpenseService: class ExpenseService {},
}));

import 'reflect-metadata';
import { ExpenseController } from './expense.controller';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { EXPENSE_SELF_APPROVING_ROLES } from '@ocopus/domain';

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

  it('list, single row and categories carry no role list (every member of the feature)', () => {
    for (const h of ['findAll', 'findById', 'findAllCategories'] as const) {
      expect(rolesOf(h)).toBeUndefined();
    }
  });

  it('the summary is for the money roles: MANAGER+ and ACCOUNTANT, never STAFF', () => {
    const roles = rolesOf('getSummary');
    expect(roles).not.toContain(USER_ROLES.STAFF);
    expect(roles).toEqual(
      expect.arrayContaining([
        USER_ROLES.MANAGER,
        USER_ROLES.RESTAURANT_OWNER,
        USER_ROLES.ACCOUNTANT,
      ]),
    );
  });
});

describe('ExpenseController: STAFF read only their own expenses', () => {
  const session = { user: { id: 'u-staff' } } as never;
  const reqAs = (role: string) => ({ businessUser: { role } }) as never;

  const make = () => {
    const service = {
      findAll: jest.fn().mockResolvedValue({ expenses: [] }),
      findByIdOrFail: jest.fn(),
    };
    return {
      service,
      controller: new ExpenseController(service as never),
    };
  };

  it('STAFF list is narrowed to the rows they submitted', async () => {
    const { service, controller } = make();
    await controller.findAll('b-1', {} as never, session, reqAs('staff'));
    expect(service.findAll).toHaveBeenCalledWith(
      'b-1',
      expect.objectContaining({ createdBy: 'u-staff' }),
    );
  });

  it('a missing role fails closed to own rows', async () => {
    const { service, controller } = make();
    await controller.findAll('b-1', {} as never, session, {} as never);
    expect(service.findAll).toHaveBeenCalledWith(
      'b-1',
      expect.objectContaining({ createdBy: 'u-staff' }),
    );
  });

  it.each([
    USER_ROLES.MANAGER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.ACCOUNTANT,
  ])('%s still lists the whole business', async (role) => {
    const { service, controller } = make();
    await controller.findAll('b-1', {} as never, session, reqAs(role));
    expect(service.findAll.mock.calls[0][1].createdBy).toBeUndefined();
  });

  it('STAFF opening someone else’s expense get a 404', async () => {
    const { service, controller } = make();
    service.findByIdOrFail.mockResolvedValue({
      id: 'e-1',
      amount: 900,
      createdBy: { id: 'u-other', name: 'Other' },
    });
    await expect(
      controller.findById('b-1', 'e-1', session, reqAs('staff')),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('STAFF open their own expense with its amount and status', async () => {
    const { service, controller } = make();
    const own = {
      id: 'e-2',
      amount: 450,
      status: 'pending',
      createdBy: { id: 'u-staff', name: 'Me' },
    };
    service.findByIdOrFail.mockResolvedValue(own);
    await expect(
      controller.findById('b-1', 'e-2', session, reqAs('staff')),
    ).resolves.toEqual({ expense: own });
  });

  it('MANAGER opens anyone’s expense', async () => {
    const { service, controller } = make();
    const other = { id: 'e-1', createdBy: { id: 'u-other', name: 'O' } };
    service.findByIdOrFail.mockResolvedValue(other);
    await expect(
      controller.findById('b-1', 'e-1', session, reqAs(USER_ROLES.MANAGER)),
    ).resolves.toEqual({ expense: other });
  });
});

describe('ExpenseController: an expense added as already paid (CQ-30)', () => {
  it('who may add it paid is exactly who may mark paid', () => {
    expect([...(rolesOf('markAsPaid') ?? [])].sort()).toEqual(
      [...EXPENSE_SELF_APPROVING_ROLES].sort(),
    );
  });

  it('forwards the caller’s role and says it was paid', async () => {
    const service = {
      create: jest.fn().mockResolvedValue({ id: 'e-1', status: 'paid' }),
    };
    const controller = new ExpenseController(service as never);
    const res = await controller.create(
      'b-1',
      { paid: true } as never,
      { user: { id: 'u-owner' } } as never,
      { businessUser: { role: 'restaurant_owner' } } as never,
    );
    expect(service.create.mock.calls[0][4]).toBe('restaurant_owner');
    expect(res.message).toBe('Expense added and paid');
  });
});
