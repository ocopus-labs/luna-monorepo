import { SearchService } from './search.service';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

/**
 * Global search must not widen what a role can list: STAFF read only the
 * expenses they submitted (the staff-money rule), so search finds only
 * those; money roles search the business's. No result carries an amount.
 */
describe('SearchService expenses scope', () => {
  const make = () => {
    const prisma = {
      expense: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'e-1',
            title: 'Milk',
            vendorName: 'Dairy',
            status: 'pending',
          },
        ]),
      },
    };
    return { prisma, service: new SearchService(prisma as never) };
  };

  it('STAFF search only their own expenses', async () => {
    const { prisma, service } = make();
    await service.globalSearch('b-1', 'milk', ['expenses'], 5, {
      userId: 'u-staff',
      role: USER_ROLES.STAFF,
    });
    expect(prisma.expense.findMany.mock.calls[0][0].where).toMatchObject({
      restaurantId: 'b-1',
      createdBy: 'u-staff',
    });
  });

  it('a missing role fails closed to own expenses', async () => {
    const { prisma, service } = make();
    await service.globalSearch('b-1', 'milk', ['expenses'], 5, {
      userId: 'u-x',
      role: undefined,
    });
    expect(prisma.expense.findMany.mock.calls[0][0].where.createdBy).toBe(
      'u-x',
    );
  });

  it.each([USER_ROLES.MANAGER, USER_ROLES.ACCOUNTANT])(
    '%s search every expense of the business',
    async (role) => {
      const { prisma, service } = make();
      await service.globalSearch('b-1', 'milk', ['expenses'], 5, {
        userId: 'u-m',
        role,
      });
      const where = prisma.expense.findMany.mock.calls[0][0].where;
      expect(where.restaurantId).toBe('b-1');
      expect(where).not.toHaveProperty('createdBy');
    },
  );

  it('selects no amount', async () => {
    const { prisma, service } = make();
    const out = await service.globalSearch('b-1', 'milk', ['expenses'], 5, {
      userId: 'u-m',
      role: USER_ROLES.MANAGER,
    });
    expect(prisma.expense.findMany.mock.calls[0][0].select).not.toHaveProperty(
      'amount',
    );
    expect(JSON.stringify(out)).not.toContain('amount');
  });
});
