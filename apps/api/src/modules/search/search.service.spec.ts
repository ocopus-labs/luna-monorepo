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
      businessId: 'b-1',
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
      expect(where.businessId).toBe('b-1');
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

/**
 * CAT-5: menu search reads the live catalog items whose name matches (one
 * scoped statement, `ILIKE` with the text escaped), with category names.
 * Before CAT-5 it read the compat copy as a category array and never
 * matched.
 */
/** The first statement a mocked `$queryRaw` got. */
const firstStatement = (m: jest.Mock) =>
  (m.mock.calls as unknown[][])[0][0] as { sql: string; values: unknown[] };

describe('SearchService menu items (CAT-5)', () => {
  const copy = {
    categories: [{ id: 'c-1', name: 'Drinks' }],
    items: [
      { id: 'i-2', categoryId: 'c-1', name: 'Masala chai', sortOrder: 2 },
      { id: 'i-1', categoryId: 'c-1', name: 'Chai latte', sortOrder: 1 },
      { id: 'i-3', categoryId: 'c-1', name: 'Coffee', sortOrder: 0 },
    ],
  };
  const make = () => {
    // Answering as stale rows (the compat copy), which every caller
    // filters the same way as rows.
    const $queryRaw = jest.fn().mockResolvedValue([
      {
        head: {
          revision: 1,
          menuVersion: '1',
          lastPublished: null,
          stale: true,
        },
        json: copy,
        rows: null,
        overrides: null,
      },
    ]);
    return { $queryRaw, service: new SearchService({ $queryRaw } as never) };
  };

  it('finds matching names, ordered, limited, with the category', async () => {
    const { $queryRaw, service } = make();
    const res = await service.globalSearch('b-1', 'CHAI', ['menu'], 5, {
      userId: 'u',
      role: USER_ROLES.STAFF,
    });
    expect(res.results).toEqual([
      {
        type: 'menu_item',
        id: 'i-1',
        title: 'Chai latte',
        subtitle: 'Drinks',
        url: '/menu/items/i-1',
      },
      {
        type: 'menu_item',
        id: 'i-2',
        title: 'Masala chai',
        subtitle: 'Drinks',
        url: '/menu/items/i-2',
      },
    ]);
    const sql = firstStatement($queryRaw);
    expect(sql.values[0]).toBe('b-1');
    expect(sql.sql).toMatch(/t\.name ILIKE \?/);
    expect(sql.values).toContain('%CHAI%');
  });

  it('escapes LIKE wildcards in the text', async () => {
    const { $queryRaw, service } = make();
    await service.globalSearch('b-1', '50%_off', ['menu'], 5, {
      userId: 'u',
      role: USER_ROLES.STAFF,
    });
    expect(firstStatement($queryRaw).values).toContain('%50\\%\\_off%');
  });
});
