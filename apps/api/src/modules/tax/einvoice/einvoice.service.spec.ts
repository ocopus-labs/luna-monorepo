import { Test } from '@nestjs/testing';
import { ServiceUnavailableException } from '@nestjs/common';
import { EinvoiceService } from './einvoice.service';
import { TaxService } from '../tax.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { TaxSettings } from '../interfaces';

/**
 * These tests pin the fail-closed gate on simulated e-way bills, and that
 * the simulated IRN generator is gone (RX-24: an IRN only comes from the
 * IRP, through `EinvoiceDocumentsService`).
 *
 * There is no e-way bill integration yet (RX-25), so every e-way bill this
 * module can produce is legally invalid. The gate exists so those values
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

  it('has no IRN generator any more (RX-24)', () => {
    expect(
      (service as unknown as Record<string, unknown>).generateIrn,
    ).toBeUndefined();
  });

  describe('production', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'production';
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

    it('refuses to generate an e-way bill', async () => {
      await expect(
        service.generateEwayBill('biz-1', 'order-1'),
      ).rejects.toThrow(ServiceUnavailableException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    });

    it('does not fall back to simulation when the flag is not exactly "true"', async () => {
      process.env.EINVOICE_ALLOW_SIMULATION = '1';

      await expect(
        service.generateEwayBill('biz-1', 'order-1'),
      ).rejects.toThrow(ServiceUnavailableException);
    });
  });

  describe('non-production with explicit opt-in', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'development';
      process.env.EINVOICE_ALLOW_SIMULATION = 'true';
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
