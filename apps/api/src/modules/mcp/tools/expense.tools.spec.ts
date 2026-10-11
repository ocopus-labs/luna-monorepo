import { z } from 'zod';
import { getEffectivePermissions, USER_ROLES } from '@ocopus/domain';
import { McpContext } from '../interfaces';
import { registerExpenseTools } from './expense.tools';

/**
 * The MCP expense tools follow the REST role matrix (finance-brief §3, D3):
 * every reader lists and summarises, adding needs `expense:create`, which the
 * accountant's effective permissions never include, and dates are calendar
 * keys passed straight to the service (D9).
 */

type Handler = (args: Record<string, unknown>) => Promise<unknown>;

function setup(permissions: string[]) {
  const tools = new Map<
    string,
    { schema: Record<string, z.ZodTypeAny>; handler: Handler }
  >();
  const server = {
    tool: (
      name: string,
      _d: string,
      schema: Record<string, z.ZodTypeAny>,
      handler: Handler,
    ) => tools.set(name, { schema, handler }),
  };
  const expenseService = {
    findAll: jest.fn().mockResolvedValue({ expenses: [], total: 0 }),
    getSummary: jest.fn().mockResolvedValue({ totalAmount: 0 }),
    findAllCategories: jest.fn().mockResolvedValue([]),
    create: jest.fn().mockResolvedValue({ id: 'e-1' }),
  };
  const ctx = {
    businessId: 'biz-a',
    userId: 'user-1',
    hasScope: () => true,
    hasPermission: (p: string) => permissions.includes(p),
    canDestruct: () => false,
    audit: jest.fn().mockResolvedValue(undefined),
    expenseService,
  } as unknown as McpContext;
  registerExpenseTools(server as never, ctx);
  return { tools, expenseService };
}

describe('MCP expense tools', () => {
  it('ACCOUNTANT reads but never gets create-expense (D3)', () => {
    const { tools } = setup(
      getEffectivePermissions(USER_ROLES.ACCOUNTANT, [
        // Even a stored grant can't lift the accountant above the role.
        'analytics:view',
        'expense:read',
        'expense:create',
        'expense:approve',
      ]),
    );
    expect([...tools.keys()].sort()).toEqual([
      'get-expense-summary',
      'list-expense-categories',
      'list-expenses',
    ]);
  });

  it('STAFF add expenses and read categories, but never the ledger or totals (BE-AI-12)', () => {
    const { tools } = setup(getEffectivePermissions(USER_ROLES.STAFF));
    expect([...tools.keys()].sort()).toEqual([
      'create-expense',
      'list-expense-categories',
    ]);
  });

  it.each([USER_ROLES.RESTAURANT_OWNER, USER_ROLES.MANAGER])(
    '%s may add an expense',
    (role) => {
      const { tools } = setup(getEffectivePermissions(role));
      expect(tools.has('create-expense')).toBe(true);
    },
  );

  it('list-expenses passes the date keys and status list to the service', async () => {
    const { tools, expenseService } = setup(['expense:read', 'analytics:view']);
    const list = tools.get('list-expenses')!;
    const args = z.object(list.schema).parse({
      from: '2026-10-01',
      to: '2026-10-31',
      status: 'approved,paid',
    });
    await list.handler(args);
    expect(expenseService.findAll).toHaveBeenCalledWith('biz-a', {
      categoryId: undefined,
      status: 'approved,paid',
      from: '2026-10-01',
      to: '2026-10-31',
      limit: 20,
      offset: 0,
    });
  });

  it('rejects an ISO instant where a calendar date is expected', () => {
    const { tools } = setup(['expense:read', 'expense:create']);
    const create = tools.get('create-expense')!;
    expect(() =>
      z.object(create.schema).parse({
        title: 'Milk',
        categoryId: 'c-1',
        amount: 120.5,
        expenseDate: '2026-10-05T18:30:00.000Z',
        paymentMethod: 'cash',
      }),
    ).toThrow();
    expect(() =>
      z.object(create.schema).parse({
        title: 'Milk',
        categoryId: 'c-1',
        amount: 120.555,
        expenseDate: '2026-10-05',
        paymentMethod: 'cash',
      }),
    ).toThrow();
    expect(() =>
      z.object(create.schema).parse({
        title: 'Milk',
        categoryId: 'c-1',
        amount: 10,
        expenseDate: '2026-02-31',
        paymentMethod: 'cash',
      }),
    ).toThrow();
  });

  it.each([19.99, 1.1, 0.29, 4.35, 0.07])(
    'accepts %s (2 dp, float-safe)',
    (amount) => {
      const { tools } = setup(['expense:create']);
      const create = tools.get('create-expense')!;
      expect(() =>
        z.object(create.schema).parse({
          title: 'Milk',
          categoryId: 'c-1',
          amount,
          expenseDate: '2026-10-05',
          paymentMethod: 'cash',
        }),
      ).not.toThrow();
    },
  );
});
