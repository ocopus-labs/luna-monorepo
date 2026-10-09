// Role gates on the finance reads (BE-FIN-04, D3, D12), on the real
// controller with the service mocked.
jest.mock('./payment.service', () => ({
  PaymentService: class PaymentService {},
}));

import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { PaymentController } from './payment.controller';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

const ROLES_KEY = 'businessRoles';

function setup() {
  const service = {
    getPayments: jest.fn().mockResolvedValue({ payments: [], total: 0 }),
    getPaymentSummary: jest.fn().mockResolvedValue({ summary: {} }),
  };
  const controller = new PaymentController(service as never);
  const session = { user: { id: 'u-1' } } as never;
  const req = (role: string) => ({ businessUser: { role } });
  return { service, controller, session, req };
}

const rolesOf = (handler: keyof PaymentController): string[] | undefined => {
  const fn = PaymentController.prototype[handler] as unknown as object;
  for (const key of Reflect.getMetadataKeys(fn)) {
    const v = Reflect.getMetadata(key, fn);
    if (Array.isArray(v) && v.includes(USER_ROLES.MANAGER)) return v;
  }
  return Reflect.getMetadata(ROLES_KEY, fn);
};

describe('PaymentController finance gates', () => {
  it('STAFF without scope=own_shift is 403 ROLE_REQUIRED', async () => {
    const { controller, session, req, service } = setup();
    const err = await controller
      .getPayments('b-1', session, {}, req(USER_ROLES.STAFF))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse()).toMatchObject({ code: 'ROLE_REQUIRED' });
    expect(service.getPayments).not.toHaveBeenCalled();
  });

  it('STAFF with scope=own_shift gets their own shift, as themselves', async () => {
    const { controller, session, req, service } = setup();
    await controller.getPayments(
      'b-1',
      session,
      { scope: 'own_shift' },
      req(USER_ROLES.STAFF),
    );
    expect(service.getPayments).toHaveBeenCalledWith(
      'b-1',
      expect.objectContaining({ scope: 'own_shift', actorId: 'u-1' }),
    );
  });

  it.each([
    USER_ROLES.ACCOUNTANT,
    USER_ROLES.MANAGER,
    USER_ROLES.RESTAURANT_OWNER,
  ])('%s reads the full list', async (role) => {
    const { controller, session, req, service } = setup();
    await controller.getPayments(
      'b-1',
      session,
      { from: '2026-10-01', to: '2026-10-08' },
      req(role),
    );
    expect(service.getPayments).toHaveBeenCalledWith(
      'b-1',
      expect.objectContaining({ from: '2026-10-01', to: '2026-10-08' }),
    );
  });

  it('summary and export: MANAGER+ and ACCOUNTANT, never STAFF (D3)', () => {
    for (const handler of ['getPaymentSummary', 'exportPayments'] as const) {
      const roles = rolesOf(handler);
      expect(roles).toEqual(
        expect.arrayContaining([USER_ROLES.ACCOUNTANT, USER_ROLES.MANAGER]),
      );
      expect(roles).not.toContain(USER_ROLES.STAFF);
    }
  });

  it('refund stays MANAGER+ (no ACCOUNTANT, no STAFF)', () => {
    const roles = rolesOf('processRefund');
    expect(roles).not.toContain(USER_ROLES.ACCOUNTANT);
    expect(roles).not.toContain(USER_ROLES.STAFF);
  });
});
