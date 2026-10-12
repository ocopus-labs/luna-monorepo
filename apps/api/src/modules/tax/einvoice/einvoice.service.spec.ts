import { Test } from '@nestjs/testing';
import { ServiceUnavailableException } from '@nestjs/common';
import { EinvoiceService } from './einvoice.service';
import { TaxService } from '../tax.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { TaxSettings } from '../interfaces';
import { generateIrn as generateIrnHash } from './irn-generator';

/**
 * These tests pin the fail-closed gate on simulated e-invoicing.
 *
 * There is no IRP/GSP integration in this codebase, so every IRN / e-way bill
 * this module can produce is legally invalid. The gate exists so those values
 * can never be emitted in production or without an explicit opt-in, and so they
 * are stored in a way that cannot be mistaken for a registered e-invoice.
 */

const GST_SETTINGS: TaxSettings = {
  enabled: true,
  regime: 'gst_india',
  registrationNumber: '27AAPFU0939F1ZV',
  legalName: 'Test Business',
  regionCode: '27',
  regionName: 'Maharashtra',
  defaultTaxRate: 18,
  invoicePrefix: 'INV',
  financialYearStart: 4,
  gstConfig: {
    compositionScheme: false,
    placeOfSupply: '27',
    eInvoiceEnabled: true,
  },
};

const makePrismaMock = () => ({
  order: {
    findFirst: jest.fn(),
    update: jest.fn(),
  },
});

describe('EinvoiceService — simulation gate', () => {
  let service: EinvoiceService;
  let prisma: ReturnType<typeof makePrismaMock>;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    prisma = makePrismaMock();

    const taxService = {
      getSettings: jest.fn().mockResolvedValue(GST_SETTINGS),
      getCurrentFinancialYear: jest.fn().mockReturnValue('2026-27'),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        EinvoiceService,
        { provide: PrismaService, useValue: prisma },
        { provide: TaxService, useValue: taxService },
      ],
    }).compile();

    service = moduleRef.get(EinvoiceService);
    jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
    jest.spyOn(service['logger'], 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.clearAllMocks();
  });

  describe('production', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'production';
    });

    it('refuses to generate an IRN even when simulation is opted into', async () => {
      process.env.EINVOICE_ALLOW_SIMULATION = 'true';

      await expect(service.generateIrn('biz-1', 'order-1')).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(prisma.order.update).not.toHaveBeenCalled();
    });

    it('refuses to generate an e-way bill even when simulation is opted into', async () => {
      process.env.EINVOICE_ALLOW_SIMULATION = 'true';

      await expect(
        service.generateEwayBill('biz-1', 'order-1'),
      ).rejects.toThrow(ServiceUnavailableException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    });
  });

  describe('non-production without opt-in', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'development';
      delete process.env.EINVOICE_ALLOW_SIMULATION;
    });

    it('refuses to generate an IRN', async () => {
      await expect(service.generateIrn('biz-1', 'order-1')).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(prisma.order.update).not.toHaveBeenCalled();
    });

    it('does not fall back to simulation when the flag is not exactly "true"', async () => {
      process.env.EINVOICE_ALLOW_SIMULATION = '1';

      await expect(service.generateIrn('biz-1', 'order-1')).rejects.toThrow(
        ServiceUnavailableException,
      );
    });
  });

  describe('non-production with explicit opt-in', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'development';
      process.env.EINVOICE_ALLOW_SIMULATION = 'true';
    });

    it('marks a generated IRN as "simulated", never "generated" or "registered"', async () => {
      prisma.order.findFirst.mockResolvedValue({
        id: 'order-1',
        invoiceNumber: 'INV/2026-27/0001',
        irn: null,
        einvoiceStatus: null,
        paymentStatus: 'paid',
      });
      prisma.order.update.mockImplementation(({ data }: any) =>
        Promise.resolve({ id: 'order-1', ...data }),
      );

      await service.generateIrn('biz-1', 'order-1');

      const { data } = prisma.order.update.mock.calls[0][0];
      expect(data.einvoiceStatus).toBe('simulated');
      expect(data.irn).toEqual(expect.any(String));
    });

    it("hashes the invoice's own FY, read in the business time zone", async () => {
      // 31 Mar 2027 19:00 UTC is 1 Apr 00:30 IST: FY 2027-28 for an IST shop.
      prisma.order.findFirst.mockResolvedValue({
        id: 'order-1',
        invoiceNumber: 'INV2728/000001',
        invoicedAt: new Date('2027-03-31T19:00:00Z'),
        irn: null,
        einvoiceStatus: null,
        paymentStatus: 'paid',
        restaurant: { timezone: 'Asia/Kolkata' },
      });
      prisma.order.update.mockImplementation(({ data }: any) =>
        Promise.resolve({ id: 'order-1', ...data }),
      );

      await service.generateIrn('biz-1', 'order-1');

      const { data } = prisma.order.update.mock.calls[0][0];
      expect(data.irn).toBe(
        generateIrnHash(
          GST_SETTINGS.registrationNumber,
          '2027-28',
          'INV',
          'INV2728/000001',
        ),
      );
    });

    it('prefixes the e-way bill number so it cannot read as a genuine NIC number', async () => {
      prisma.order.findFirst.mockResolvedValue({
        id: 'order-1',
        orderType: 'delivery',
        pricing: { total: 75_000 },
        ewayBillNumber: null,
        irn: null,
        einvoiceStatus: null,
      });
      prisma.order.update.mockImplementation(({ data }: any) =>
        Promise.resolve({ id: 'order-1', ...data }),
      );

      await service.generateEwayBill('biz-1', 'order-1');

      const { data } = prisma.order.update.mock.calls[0][0];
      expect(data.ewayBillNumber).toMatch(/^SIMULATED-EWB/);
    });
  });
});
