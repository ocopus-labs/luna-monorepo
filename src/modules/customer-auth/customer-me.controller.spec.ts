// Mock ESM-only better-auth dep before any import that transitively pulls it in
// eslint-disable-next-line @typescript-eslint/no-unsafe-return
jest.mock('better-auth/node', () => ({ fromNodeHeaders: jest.fn((h) => h) }));
// Mock the customer-auth barrel so CUSTOMER_AUTH_INSTANCE is stable
jest.mock('./customer-auth.module', () => ({
  CUSTOMER_AUTH_INSTANCE: Symbol('CUSTOMER_AUTH_INSTANCE'),
  CustomerAuthModule: class {},
}));

import { Test } from '@nestjs/testing';
import { CustomerMeController } from './customer-me.controller';
import { CustomerMeService } from './customer-me.service';
import { CustomerAuthGuard } from '../../lib/common/guards/customer-auth.guard';

const makeServiceMock = () => ({
  getProfile: jest.fn(),
  getLoyalty: jest.fn(),
  getOrders: jest.fn(),
  listSessions: jest.fn(),
  revokeSession: jest.fn(),
});

// Minimal stub so the guard can be resolved without Better Auth instance
const guardStub = { canActivate: jest.fn().mockReturnValue(true) };

describe('CustomerMeController', () => {
  let controller: CustomerMeController;
  let service: ReturnType<typeof makeServiceMock>;

  beforeEach(async () => {
    service = makeServiceMock();
    const module = await Test.createTestingModule({
      controllers: [CustomerMeController],
      providers: [{ provide: CustomerMeService, useValue: service }],
    })
      .overrideGuard(CustomerAuthGuard)
      .useValue(guardStub)
      .compile();

    controller = module.get(CustomerMeController);
  });

  it('has CustomerAuthGuard applied at class level', () => {
    // Reflect metadata check: guards are attached via UseGuards decorator
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const guards: unknown[] = Reflect.getMetadata(
      '__guards__',
      CustomerMeController,
    );
    expect(guards).toContain(CustomerAuthGuard);
  });

  describe('profile()', () => {
    it('delegates to service.getProfile with endCustomer id', async () => {
      const profile = { id: 'ec-1', email: 'a@b.com' };
      service.getProfile.mockResolvedValue(profile);
      const result = await controller.profile({ id: 'ec-1' });
      expect(service.getProfile).toHaveBeenCalledWith('ec-1');
      expect(result).toBe(profile);
    });
  });

  describe('loyalty()', () => {
    it('wraps service result in { loyalty }', async () => {
      service.getLoyalty.mockResolvedValue([{ customerId: 'c-1' }]);
      const result = await controller.loyalty({ id: 'ec-1' });
      expect(service.getLoyalty).toHaveBeenCalledWith('ec-1');
      expect(result).toEqual({ loyalty: [{ customerId: 'c-1' }] });
    });
  });

  describe('orders()', () => {
    it('parses limit string and delegates', async () => {
      const page = { orders: [], nextCursor: null };
      service.getOrders.mockResolvedValue(page);
      const result = await controller.orders(
        { id: 'ec-1' },
        'res-a',
        'cursor-abc',
        '10',
      );
      expect(service.getOrders).toHaveBeenCalledWith('ec-1', {
        slug: 'res-a',
        cursor: 'cursor-abc',
        limit: 10,
      });
      expect(result).toBe(page);
    });

    it('passes undefined limit when limitStr is absent', async () => {
      service.getOrders.mockResolvedValue({ orders: [], nextCursor: null });
      await controller.orders({ id: 'ec-1' }, undefined, undefined, undefined);
      expect(service.getOrders).toHaveBeenCalledWith('ec-1', {
        slug: undefined,
        cursor: undefined,
        limit: undefined,
      });
    });
  });

  describe('sessions()', () => {
    it('wraps service result in { sessions } and passes session id from req', async () => {
      service.listSessions.mockResolvedValue([]);
      const mockReq = { endCustomerSession: { id: 's-current' } };
      const result = await controller.sessions({ id: 'ec-1' }, mockReq);
      expect(service.listSessions).toHaveBeenCalledWith('ec-1', 's-current');
      expect(result).toEqual({ sessions: [] });
    });

    it('passes undefined session id when req has no endCustomerSession', async () => {
      service.listSessions.mockResolvedValue([]);
      const result = await controller.sessions({ id: 'ec-1' }, {});
      expect(service.listSessions).toHaveBeenCalledWith('ec-1', undefined);
      expect(result).toEqual({ sessions: [] });
    });
  });

  describe('revokeSession()', () => {
    it('delegates to service.revokeSession', async () => {
      service.revokeSession.mockResolvedValue({ revoked: true });
      const result = await controller.revokeSession({ id: 'ec-1' }, 's-1');
      expect(service.revokeSession).toHaveBeenCalledWith('ec-1', 's-1');
      expect(result).toEqual({ revoked: true });
    });
  });
});
