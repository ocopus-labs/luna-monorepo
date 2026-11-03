import { Reflector } from '@nestjs/core';
import { CustomerController } from './customer.controller';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

/**
 * Who may reach which customer endpoint (customers-brief §3, D8, BE-CUS-23).
 *
 * These assert the metadata the guard actually resolves, using the same
 * `getAllAndOverride([handler, class])` lookup `BusinessAccessGuard` performs,
 * rather than re-testing the guard. `BusinessAccessGuard` treats absent
 * metadata as "no restriction", so the class-level floor is what keeps a
 * handler added tomorrow from being open to every member.
 *
 * The floor is the till: SA/FO/OWNER/MANAGER/STAFF (STAFF looks customers up
 * at the POS, masked in lists). Bulk extraction, DSR, merge, consent writes
 * and delete are manager-only. ACCOUNTANT reaches the figure strip only.
 */

const reflector = new Reflector();

function rolesFor(method: keyof CustomerController): string[] | undefined {
  return reflector.getAllAndOverride<string[]>(BUSINESS_ROLES_KEY, [
    CustomerController.prototype[method],
    CustomerController,
  ]);
}

const R = USER_ROLES;
const FLOOR = [
  R.SUPER_ADMIN,
  R.FRANCHISE_OWNER,
  R.RESTAURANT_OWNER,
  R.MANAGER,
  R.STAFF,
];
const MANAGERS = [
  R.SUPER_ADMIN,
  R.FRANCHISE_OWNER,
  R.RESTAURANT_OWNER,
  R.MANAGER,
];

/** Every route on the controller, so a new one cannot slip past unlisted. */
const ALL_ROUTES = [
  'create',
  'list',
  'search',
  'lookup',
  'getStats',
  'getActivity',
  'getInsights',
  'exportCsv',
  'duplicates',
  'consentNotice',
  'mergePreview',
  'merge',
  'findById',
  'listOrders',
  'listConsents',
  'recordConsent',
  'dataExport',
  'erase',
  'update',
  'delete',
] as const satisfies readonly (keyof CustomerController)[];

const MANAGER_ONLY = [
  // Lifetime value and top spenders: a money figure, never STAFF.
  'getInsights',
  'exportCsv',
  'duplicates',
  'mergePreview',
  'merge',
  'recordConsent',
  'dataExport',
  'erase',
  'delete',
] as const;

const TILL = ALL_ROUTES.filter(
  (m) =>
    m !== 'getStats' &&
    m !== 'getActivity' &&
    !(MANAGER_ONLY as readonly string[]).includes(m),
);

describe('CustomerController — role metadata', () => {
  it('ALL_ROUTES lists every handler on the controller', () => {
    const methods = Object.getOwnPropertyNames(
      CustomerController.prototype,
    ).filter((n) => n !== 'constructor');
    expect([...methods].sort()).toEqual([...ALL_ROUTES].sort());
  });

  it('the class floor is SA/FO/OWNER/MANAGER/STAFF', () => {
    expect(
      reflector.get<string[]>(BUSINESS_ROLES_KEY, CustomerController),
    ).toEqual(FLOOR);
  });

  it.each(ALL_ROUTES)(
    '%s requires a role and names no removed viewer role',
    (method) => {
      const roles = rolesFor(method);
      expect(roles?.length).toBeGreaterThan(0);
      expect(roles).not.toContain('viewer');
    },
  );

  it.each(TILL)('%s is the till floor (STAFF included)', (method) => {
    expect(rolesFor(method)).toEqual(FLOOR);
  });

  it.each(MANAGER_ONLY)(
    '%s is manager-only: no STAFF, no ACCOUNTANT',
    (method) => {
      expect(rolesFor(method)).toEqual(MANAGERS);
      expect(rolesFor(method)).not.toContain(R.STAFF);
    },
  );

  it('stats adds ACCOUNTANT to the floor', () => {
    expect(rolesFor('getStats')).toEqual([...FLOOR, R.ACCOUNTANT]);
  });

  it('activity (counts only) adds ACCOUNTANT to the floor, like stats', () => {
    expect(rolesFor('getActivity')).toEqual([...FLOOR, R.ACCOUNTANT]);
  });

  it('stats and activity are the only routes the accountant can reach', () => {
    const reachable = ALL_ROUTES.filter((m) =>
      rolesFor(m)?.includes(R.ACCOUNTANT),
    );
    expect(reachable).toEqual(['getStats', 'getActivity']);
  });
});

describe('CustomerController — delegation', () => {
  const session = { user: { id: 'u-1' } } as never;
  const make = () => {
    const customerService = {
      list: jest.fn().mockResolvedValue({}),
      exportCsv: jest.fn().mockResolvedValue([
        {
          name: 'Asha',
          phone: '+919876543210',
          phoneLast4: '3210',
          email: 'a@x.in',
          emailMarketing: 'granted',
          status: 'active',
          tags: ['vip'],
          createdAt: new Date('2026-10-01T00:00:00Z'),
        },
      ]),
    };
    const ctrl = new CustomerController(
      customerService as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { ctrl, customerService };
  };

  it("list passes the caller's business role, so masking is decided server-side", async () => {
    const { ctrl, customerService } = make();
    await ctrl.list('r-1', {} as never, session, { role: 'staff' } as never);
    expect(customerService.list).toHaveBeenCalledWith(
      'r-1',
      {},
      { userId: 'u-1', role: 'staff' },
    );
  });

  it('order history asks for totals only for a revenue role', async () => {
    const customerService = { listOrders: jest.fn().mockResolvedValue({}) };
    const ctrl = new CustomerController(
      customerService as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await ctrl.listOrders('r-1', 'c-1', { role: 'staff' } as never);
    expect(customerService.listOrders).toHaveBeenLastCalledWith(
      'r-1',
      'c-1',
      10,
      false,
    );
    await ctrl.listOrders('r-1', 'c-1', { role: 'manager' } as never);
    expect(customerService.listOrders).toHaveBeenLastCalledWith(
      'r-1',
      'c-1',
      10,
      true,
    );
  });

  it('search moves the term out of the filters', async () => {
    const { ctrl, customerService } = make();
    await ctrl.search(
      'r-1',
      { term: '9876543210', limit: 10 } as never,
      session,
      { role: 'manager' } as never,
    );
    expect(customerService.list).toHaveBeenCalledWith(
      'r-1',
      { limit: 10 },
      { userId: 'u-1', role: 'manager' },
      '9876543210',
    );
  });

  it('export is no-store and keeps an E.164 phone as data (no formula-guard quote)', async () => {
    const { ctrl } = make();
    const res = { set: jest.fn(), send: jest.fn((b: string) => b) };
    await ctrl.exportCsv(
      'r-1',
      {} as never,
      session,
      { role: 'manager' } as never,
      { ip: '1', headers: {} },
      res as never,
    );
    expect(res.set).toHaveBeenCalledWith(
      expect.objectContaining({ 'Cache-Control': 'no-store' }),
    );
    const csv = res.send.mock.calls[0][0];
    expect(csv.split('\n')[0]).toBe(
      'Name,Phone,Phone last 4,Email,Email marketing,Status,Tags,Created',
    );
    expect(csv).toContain(
      'Asha,+919876543210,3210,a@x.in,granted,active,vip,2026-10-01',
    );
    expect(csv).not.toContain("'+91");
  });
});
