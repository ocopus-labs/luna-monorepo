// The blind count on the server (finance-brief D7): STAFF open, count and
// close the drawer but no response they get carries the expected amount, the
// difference, the session totals or the movements. Money roles are unchanged.
jest.mock('./cash-drawer.service', () => ({
  CashDrawerService: class CashDrawerService {},
}));

import 'reflect-metadata';
import { CashDrawerController } from './cash-drawer.controller';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

const TOTALS = {
  openingAmount: 2000,
  salesCount: 3,
  salesTotal: 1450,
  refundsCount: 1,
  refundsTotal: 200,
  payoutsCount: 0,
  payoutsTotal: 0,
  adjustmentsCount: 0,
  adjustmentsTotal: 0,
  cashInCount: 3,
  cashInTotal: 1450,
  cashOutCount: 1,
  cashOutTotal: 200,
  expectedAmount: 3250,
};

const detail = (status: 'open' | 'closed') => ({
  id: 's-1',
  status,
  currency: 'INR',
  blind: false,
  openingAmount: 2000,
  expectedAmount: 3250,
  actualAmount: status === 'closed' ? 3100 : null,
  difference: status === 'closed' ? -150 : null,
  denominations: null,
  notes: null,
  openedAt: new Date('2026-10-11T03:00:00Z'),
  closedAt: status === 'closed' ? new Date('2026-10-11T15:00:00Z') : null,
  openedBy: { id: 'u-1', name: 'Asha' },
  closedBy: null,
  totals: TOTALS,
  movements: [
    {
      id: 'm-1',
      kind: 'sale' as const,
      direction: 'in' as const,
      amount: 1450,
      orderId: 'o-1',
      orderNumber: '101',
      paymentId: 'p-1',
      performedBy: null,
      performedAt: '2026-10-11T05:00:00Z',
    },
  ],
});

const make = () => {
  const service = {
    getCurrentSession: jest.fn().mockResolvedValue({
      blind: false,
      session: detail('open'),
      lastClosed: {
        id: 's-0',
        closedAt: new Date('2026-10-10T15:00:00Z'),
        closedBy: { id: 'u-2', name: 'Ravi' },
        difference: -75,
      },
      currency: 'INR',
      varianceNoteThreshold: 100,
      asOf: '2026-10-11T06:00:00Z',
    }),
    openDrawer: jest
      .fn()
      .mockResolvedValue({ message: 'opened', session: detail('open') }),
    closeDrawer: jest
      .fn()
      .mockResolvedValue({ message: 'closed', session: detail('closed') }),
    drawerStatus: jest.fn().mockResolvedValue({ open: false, required: true }),
  };
  return {
    service,
    controller: new CashDrawerController(service as never),
  };
};

const as = (role: string) => ({ role, permissions: [] }) as never;
const session = { user: { id: 'u-1' } } as never;

/** No figure the drawer computes may appear anywhere in a blind response. */
const expectNoComputedMoney = (body: unknown) => {
  const json = JSON.stringify(body);
  for (const figure of [
    '3250',
    '1450',
    '-150',
    '-75',
    'salesTotal',
    'cashInTotal',
  ]) {
    expect(json).not.toContain(figure);
  }
};

describe('CashDrawerController blind count for STAFF', () => {
  it('current: STAFF get blind: true and no expected, totals, movements or last difference', async () => {
    const { controller } = make();
    const body = await controller.getCurrentSession(
      'b-1',
      as(USER_ROLES.STAFF),
    );
    expect(body.blind).toBe(true);
    expect(body.session).toMatchObject({
      blind: true,
      expectedAmount: null,
      difference: null,
      totals: null,
      movements: [],
      // What STAFF typed themselves stays.
      openingAmount: 2000,
    });
    expect(body.lastClosed).toMatchObject({ id: 's-0', difference: null });
    expectNoComputedMoney(body);
  });

  it('open: STAFF get the blind session back', async () => {
    const { controller } = make();
    const body = await controller.openDrawer(
      'b-1',
      { openingAmount: 2000 } as never,
      session,
      as(USER_ROLES.STAFF),
    );
    expect(body.session.blind).toBe(true);
    expectNoComputedMoney(body);
  });

  it('close: STAFF close blind (the service is told) and see only their own count', async () => {
    const { controller, service } = make();
    const body = await controller.closeDrawer(
      'b-1',
      { actualAmount: 3100 } as never,
      session,
      as(USER_ROLES.STAFF),
    );
    expect(service.closeDrawer).toHaveBeenCalledWith(
      'b-1',
      'u-1',
      { actualAmount: 3100 },
      { blind: true, role: USER_ROLES.STAFF },
    );
    expect(body.session).toMatchObject({
      blind: true,
      actualAmount: 3100,
      expectedAmount: null,
      difference: null,
      totals: null,
    });
    expectNoComputedMoney(body);
  });

  it('an unknown role fails closed to the blind view', async () => {
    const { controller } = make();
    const body = await controller.getCurrentSession('b-1', as('nobody'));
    expect(body.blind).toBe(true);
  });

  it.each([
    USER_ROLES.MANAGER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.ACCOUNTANT,
  ])('%s keep the full drawer', async (role) => {
    const { controller, service } = make();
    const current = await controller.getCurrentSession('b-1', as(role));
    expect(current.blind).toBe(false);
    expect(current.session?.expectedAmount).toBe(3250);
    expect(current.session?.totals).toEqual(TOTALS);
    expect(current.session?.movements).toHaveLength(1);
    expect(current.lastClosed?.difference).toBe(-75);

    const closed = await controller.closeDrawer(
      'b-1',
      { actualAmount: 3100 } as never,
      session,
      as(role),
    );
    expect(service.closeDrawer).toHaveBeenLastCalledWith(
      'b-1',
      'u-1',
      { actualAmount: 3100 },
      // QA P2-7: the role decides who may close someone else's drawer.
      { blind: false, role },
    );
    expect(closed.session.difference).toBe(-150);
  });
});

describe('CashDrawerController status (CQ-3)', () => {
  it('answers open/required only (no figures), for every member', async () => {
    const { controller, service } = make();
    const body = await controller.getStatus('b-1');
    expect(service.drawerStatus).toHaveBeenCalledWith('b-1');
    expect(body).toEqual({ open: false, required: true });
  });

  it('declares no role floor: STAFF read it like the open route allows them to open', () => {
    const roles = Reflect.getMetadata(
      'businessRoles',
      CashDrawerController.prototype.getStatus,
    ) as unknown;
    expect(roles ?? null).toBeNull();
    const openRoles = Reflect.getMetadata(
      'businessRoles',
      CashDrawerController.prototype.openDrawer,
    ) as unknown;
    expect(JSON.stringify(openRoles ?? [])).toContain(USER_ROLES.STAFF);
  });
});
