import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { EinvoiceService } from './einvoice.service';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * The simulated paths are gone: RX-24 removed the IRN generator (an IRN
 * only comes from the IRP, through `EinvoiceDocumentsService`) and RX-25
 * the simulated e-way bill (a number only comes from the e-way bill portal,
 * through `EwayBillService`). What is left is the status read.
 */
describe('EinvoiceService', () => {
  let service: EinvoiceService;
  const prisma = { order: { findFirst: jest.fn() } };

  beforeEach(async () => {
    jest.resetAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        EinvoiceService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    service = moduleRef.get(EinvoiceService);
  });

  it('has no IRN generator (RX-24) and no simulated e-way bill (RX-25)', () => {
    const s = service as unknown as Record<string, unknown>;
    expect(s.generateIrn).toBeUndefined();
    expect(s.generateEwayBill).toBeUndefined();
  });

  it('reads the status tenant-scoped, and never reports a simulated e-way bill', async () => {
    prisma.order.findFirst.mockResolvedValue({
      id: 'o1',
      irn: null,
      irnGeneratedAt: null,
      ewayBillNumber: 'SIMULATED-EWBXYZ',
      einvoiceStatus: null,
    });
    const out = await service.getEinvoiceStatus('biz-1', 'o1');
    expect(prisma.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'o1', businessId: 'biz-1', deletedAt: null },
      }),
    );
    expect(out.ewayBillNumber).toBeNull();
  });

  it('keeps a real 12-digit number', async () => {
    prisma.order.findFirst.mockResolvedValue({
      id: 'o1',
      irn: null,
      irnGeneratedAt: null,
      ewayBillNumber: '271008683051',
      einvoiceStatus: null,
    });
    expect(
      (await service.getEinvoiceStatus('biz-1', 'o1')).ewayBillNumber,
    ).toBe('271008683051');
  });

  it('404s an order of another business', async () => {
    prisma.order.findFirst.mockResolvedValue(null);
    await expect(service.getEinvoiceStatus('biz-1', 'o1')).rejects.toThrow(
      NotFoundException,
    );
  });
});
