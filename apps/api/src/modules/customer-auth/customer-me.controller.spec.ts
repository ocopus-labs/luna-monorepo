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
import { EndCustomerDataExportService } from './end-customer-data-export.service';
import { EndCustomerAnonymizationService } from './end-customer-anonymization.service';
import { CustomerAuthGuard } from '../../lib/common/guards/customer-auth.guard';

const makeServiceMock = () => ({
  getProfile: jest.fn(),
  getLoyalty: jest.fn(),
  getLoyaltyNotCollecting: jest.fn().mockResolvedValue([]),
  assertNoticeAccepted: jest.fn().mockResolvedValue(undefined),
  hasDeclaredAdult: jest.fn().mockResolvedValue(false),
  recordUnderAgeRefusal: jest.fn().mockResolvedValue(undefined),
  acceptNotice: jest.fn(),
  getOrders: jest.fn(),
  getPlaces: jest.fn(),
  listSessions: jest.fn(),
  revokeSession: jest.fn(),
});

// Minimal stub so the guard can be resolved without Better Auth instance
const guardStub = { canActivate: jest.fn().mockReturnValue(true) };

describe('CustomerMeController', () => {
  let controller: CustomerMeController;
  let service: ReturnType<typeof makeServiceMock>;
  let exportService: { generateExport: jest.Mock };
  let anonymization: {
    requestDeletion: jest.Mock;
    cancelDeletion: jest.Mock;
    anonymizeEndCustomer: jest.Mock;
  };

  beforeEach(async () => {
    service = makeServiceMock();
    exportService = { generateExport: jest.fn() };
    anonymization = {
      requestDeletion: jest.fn(),
      cancelDeletion: jest.fn(),
      anonymizeEndCustomer: jest.fn().mockResolvedValue(undefined),
    };
    const module = await Test.createTestingModule({
      controllers: [CustomerMeController],
      providers: [
        { provide: CustomerMeService, useValue: service },
        { provide: EndCustomerDataExportService, useValue: exportService },
        {
          provide: EndCustomerAnonymizationService,
          useValue: anonymization,
        },
      ],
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
      expect(service.getLoyalty).toHaveBeenCalledWith('ec-1', {});
      expect(result).toEqual({
        loyalty: [{ customerId: 'c-1' }],
        notCollecting: [],
      });
      expect(service.getLoyaltyNotCollecting).toHaveBeenCalledWith('ec-1', {});
    });

    it('passes one business slug through (the guest page points line)', async () => {
      service.getLoyalty.mockResolvedValue([]);
      await controller.loyalty({ id: 'ec-1' }, 'apla-adda');
      expect(service.getLoyalty).toHaveBeenCalledWith('ec-1', {
        slug: 'apla-adda',
      });
    });

    it('ignores a repeated business key (array)', async () => {
      service.getLoyalty.mockResolvedValue([]);
      await controller.loyalty({ id: 'ec-1' }, ['a', 'b'] as unknown as string);
      expect(service.getLoyalty).toHaveBeenCalledWith('ec-1', {});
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

  describe('orders() live + business (CX3)', () => {
    it('live=1 and business are passed on; business wins over slug', async () => {
      service.getOrders.mockResolvedValue({ orders: [], nextCursor: null });
      await controller.orders(
        { id: 'ec-1' },
        'old',
        undefined,
        '5',
        '1',
        'res-b',
      );
      expect(service.getOrders).toHaveBeenCalledWith('ec-1', {
        slug: 'res-b',
        cursor: undefined,
        limit: 5,
        live: true,
      });
    });

    it('anything but 1/true is not live', async () => {
      service.getOrders.mockResolvedValue({ orders: [], nextCursor: null });
      await controller.orders(
        { id: 'ec-1' },
        undefined,
        undefined,
        undefined,
        'yes',
      );
      expect(service.getOrders).toHaveBeenCalledWith('ec-1', {
        slug: undefined,
        cursor: undefined,
        limit: undefined,
      });
    });
  });

  describe('places()', () => {
    it('delegates with the caller’s id only', async () => {
      service.getPlaces.mockResolvedValue({ places: [] });
      expect(await controller.places({ id: 'ec-1' })).toEqual({ places: [] });
      expect(service.getPlaces).toHaveBeenCalledWith('ec-1');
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

  describe('exportData() — GDPR Article 20', () => {
    it('delegates to the export service with the end-customer id', async () => {
      const pkg = { exportedAt: 'now', profile: { id: 'ec-1' } };
      exportService.generateExport.mockResolvedValue(pkg);
      const result = await controller.exportData({ id: 'ec-1' });
      expect(exportService.generateExport).toHaveBeenCalledWith('ec-1');
      // a copy: rows gain the old key beside businessId (FND-1)
      expect(result).toEqual(pkg);
    });
  });

  describe('requestDeletion() / cancelDeletion() — GDPR Article 17', () => {
    it('requestDeletion delegates to the anonymization service', async () => {
      anonymization.requestDeletion.mockResolvedValue({ message: 'ok' });
      const result = await controller.requestDeletion({ id: 'ec-1' });
      expect(anonymization.requestDeletion).toHaveBeenCalledWith('ec-1');
      expect(result).toEqual({ message: 'ok' });
    });

    it('cancelDeletion delegates to the anonymization service', async () => {
      anonymization.cancelDeletion.mockResolvedValue({ message: 'cancelled' });
      const result = await controller.cancelDeletion({ id: 'ec-1' });
      expect(anonymization.cancelDeletion).toHaveBeenCalledWith('ec-1');
      expect(result).toEqual({ message: 'cancelled' });
    });
  });

  describe('notice and age (compliance PR-5)', () => {
    it('refuses loyalty until the notice is accepted', async () => {
      service.assertNoticeAccepted.mockRejectedValueOnce(
        Object.assign(new Error('no'), { status: 403 }),
      );
      await expect(controller.loyalty({ id: 'ec-1' })).rejects.toThrow('no');
      expect(service.getLoyalty).not.toHaveBeenCalled();
    });

    it('records an adult acceptance', async () => {
      service.acceptNotice.mockResolvedValue({
        ageConfirmedAt: '2026-10-17T00:00:00.000Z',
        noticeVersion: '2.0',
      });
      await expect(
        controller.acceptNotice(
          { id: 'ec-1' },
          { noticeVersion: '2.0', adult: true },
        ),
      ).resolves.toEqual({
        ageConfirmedAt: '2026-10-17T00:00:00.000Z',
        noticeVersion: '2.0',
      });
      expect(anonymization.anonymizeEndCustomer).not.toHaveBeenCalled();
    });

    it('refuses an under-18 account: erases it at once and answers 403 UNDER_MINIMUM_AGE', async () => {
      const err = await controller
        .acceptNotice({ id: 'ec-1' }, { noticeVersion: '2.0', adult: false })
        .catch((e: unknown) => e);
      expect(anonymization.anonymizeEndCustomer).toHaveBeenCalledWith('ec-1');
      expect(service.recordUnderAgeRefusal).toHaveBeenCalledWith(
        'ec-1',
        'erased',
      );
      expect(service.acceptNotice).not.toHaveBeenCalled();
      expect((err as { getStatus(): number }).getStatus()).toBe(403);
      expect((err as { getResponse(): unknown }).getResponse()).toEqual(
        expect.objectContaining({ code: 'UNDER_MINIMUM_AGE' }),
      );
    });

    it('an account that declared 18+ before gets the 30-day deletion, not instant erasure', async () => {
      service.hasDeclaredAdult.mockResolvedValueOnce(true);
      anonymization.requestDeletion.mockResolvedValueOnce({ message: 'ok' });
      const err = await controller
        .acceptNotice({ id: 'ec-1' }, { noticeVersion: '2.0', adult: false })
        .catch((e: unknown) => e);
      expect(anonymization.anonymizeEndCustomer).not.toHaveBeenCalled();
      expect(anonymization.requestDeletion).toHaveBeenCalledWith('ec-1');
      expect(service.recordUnderAgeRefusal).toHaveBeenCalledWith(
        'ec-1',
        'scheduled',
      );
      expect((err as { getStatus(): number }).getStatus()).toBe(403);
    });
  });
});
