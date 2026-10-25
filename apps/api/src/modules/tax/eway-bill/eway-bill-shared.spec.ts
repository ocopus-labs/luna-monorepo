/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- jest mock calls are read loosely */
import { Prisma } from '@prisma/client';
import {
  irpEwbDetailsFor,
  markIrpEwbExported,
  openTransport,
  realEwayBillNumber,
  recordIrpEwayBill,
  sealTransport,
  type IrpEwayBill,
} from './eway-bill-shared';
import {
  parseIrpResponse,
  type IrpResponseRow,
} from '../einvoice/irp/irp-response';

/**
 * RX-25: the e-way bill the IRP returns with an IRN (supplier on
 * e-invoicing), and the `EwbDtls` the e-invoice file carries.
 */

const EWB = '271008685555';
const text = (q: Prisma.Sql) => q.sql.replace(/\s+/g, ' ');

const input = (over: Partial<IrpEwayBill> = {}): IrpEwayBill => ({
  outletId: 'biz-1',
  orderId: 'o-1',
  sellerGstin: '27AAPFU0939F1ZV',
  docNumber: 'INV2627/000009',
  docDate: '2026-10-25',
  value: new Prisma.Decimal('105000.00'),
  ewbNo: EWB,
  ewbDate: new Date('2026-10-25T05:00:00Z'),
  validUntil: new Date('2026-10-26T18:29:00Z'),
  userId: 'owner',
  gstinOutletIds: ['biz-1', 'biz-2'],
  ...over,
});

function tx(
  opts: {
    existing?: object | null;
    taken?: object | null;
    executed?: number;
  } = {},
) {
  const executes: Prisma.Sql[] = [];
  const t = {
    ewayBillDocument: {
      findUnique: jest.fn().mockResolvedValue(opts.existing ?? null),
      findFirst: jest.fn().mockResolvedValue(opts.taken ?? null),
      create: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    auditLog: { create: jest.fn() },
    $executeRaw: jest.fn((q: Prisma.Sql) => {
      executes.push(q);
      return Promise.resolve(opts.executed ?? 1);
    }),
  };
  return { t, executes };
}

describe('recordIrpEwayBill', () => {
  it('a new row: generated, origin irp_import, the order set tenant-scoped, audited', async () => {
    const { t, executes } = tx();
    await expect(recordIrpEwayBill(t as never, input())).resolves.toBe(true);
    expect(text(executes[0])).toContain('UPDATE orders SET eway_bill_number =');
    expect(executes[0].values).toEqual(
      expect.arrayContaining([EWB, 'o-1', 'biz-1']),
    );
    expect(t.ewayBillDocument.create.mock.calls[0][0].data).toMatchObject({
      businessId: 'biz-1',
      sourceKind: 'order',
      sourceId: 'o-1',
      status: 'generated',
      origin: 'irp_import',
      channel: 'irp',
      ewbNo: EWB,
      payload: null,
    });
    expect(t.auditLog.create.mock.calls[0][0].data).toMatchObject({
      businessId: 'biz-1',
      action: 'tax.eway_bill_recorded',
      details: { orderId: 'o-1', origin: 'irp_import' },
    });
  });

  it('an existing row is updated by id and outlet', async () => {
    const { t } = tx({ existing: { id: 'doc-1', ewbNo: null } });
    await recordIrpEwayBill(t as never, input());
    expect(t.ewayBillDocument.updateMany.mock.calls[0][0].where).toEqual({
      id: 'doc-1',
      businessId: 'biz-1',
    });
    expect(t.ewayBillDocument.create).not.toHaveBeenCalled();
  });

  it('the same number again is a no-op; another number is refused', async () => {
    const same = tx({ existing: { id: 'doc-1', ewbNo: EWB } });
    await expect(recordIrpEwayBill(same.t as never, input())).resolves.toBe(
      true,
    );
    expect(same.executes).toHaveLength(0);
    const other = tx({ existing: { id: 'doc-1', ewbNo: '271008680000' } });
    await expect(recordIrpEwayBill(other.t as never, input())).resolves.toBe(
      false,
    );
  });

  it('a number a sibling outlet on the GSTIN holds is refused', async () => {
    const { t } = tx({ taken: { id: 'doc-sib' } });
    await expect(recordIrpEwayBill(t as never, input())).resolves.toBe(false);
    expect(t.ewayBillDocument.findFirst.mock.calls[0][0].where).toEqual({
      businessId: { in: ['biz-1', 'biz-1', 'biz-2'] },
      ewbNo: EWB,
    });
  });

  it('an order with another number keyed by hand is left alone; a bad number never lands', async () => {
    const { t } = tx({ executed: 0 });
    await expect(recordIrpEwayBill(t as never, input())).resolves.toBe(false);
    expect(t.ewayBillDocument.create).not.toHaveBeenCalled();
    await expect(
      recordIrpEwayBill(tx().t as never, input({ ewbNo: '12345' })),
    ).resolves.toBe(false);
  });
});

describe('irpEwbDetailsFor / markIrpEwbExported', () => {
  it('gives EwbDtls only for valid saved transport, scoped to the outlet', async () => {
    const prisma = {
      ewayBillDocument: {
        findMany: jest.fn().mockResolvedValue([
          {
            sourceId: 'o-1',
            distanceKm: 25,
            transport: sealTransport({ mode: '1', vehicleNo: 'MH12EF4321' }),
          },
          {
            sourceId: 'o-2',
            distanceKm: 25,
            transport: sealTransport({ mode: '1' }),
          },
          { sourceId: 'o-3', distanceKm: null, transport: null },
        ]),
      },
    };
    const out = await irpEwbDetailsFor(prisma as never, 'biz-1', [
      'o-1',
      'o-2',
      'o-3',
    ]);
    expect([...out.keys()]).toEqual(['o-1']);
    expect(out.get('o-1')).toEqual({
      Distance: 25,
      TransMode: '1',
      VehNo: 'MH12EF4321',
      VehType: 'R',
    });
    expect(
      prisma.ewayBillDocument.findMany.mock.calls[0][0].where,
    ).toMatchObject({
      businessId: 'biz-1',
      channel: 'irp',
      ewbNo: null,
    });
    const t = { ewayBillDocument: { updateMany: jest.fn() } };
    await markIrpEwbExported(t as never, 'biz-1', ['o-1'], new Date());
    expect(t.ewayBillDocument.updateMany.mock.calls[0][0].where).toMatchObject({
      businessId: 'biz-1',
      sourceId: { in: ['o-1'] },
    });
  });

  it('transport round-trips through the seal; old simulated numbers read as none', () => {
    expect(
      openTransport(
        sealTransport({
          mode: '2',
          transDocNo: 'RR1',
          transDocDate: '2026-10-25',
        }),
      ),
    ).toMatchObject({
      mode: '2',
      transDocNo: 'RR1',
      transDocDate: '2026-10-25',
    });
    expect(openTransport('not json')).toBeNull();
    expect(realEwayBillNumber('SIMULATED-EWB1')).toBeNull();
    expect(realEwayBillNumber(EWB)).toBe(EWB);
  });
});

describe('IRP response: the e-way bill fields', () => {
  it('reads EwbNo / EwbDt / EwbValidTill from JSON and from a sheet, refuses a bad number', async () => {
    const [json] = await parseIrpResponse(
      Buffer.from(
        JSON.stringify({
          Irn: 'a'.repeat(64),
          AckNo: 112610000000001,
          EwbNo: 271008685555,
          EwbDt: '2026-10-25 11:28:00',
          EwbValidTill: '2026-10-26 23:59:00',
        }),
      ),
    );
    expect(json).toMatchObject<Partial<IrpResponseRow>>({
      ewbNo: EWB,
      ewbDate: new Date('2026-10-25T05:58:00Z'),
      ewbValidUntil: new Date('2026-10-26T18:29:00Z'),
    });
    const [csv] = await parseIrpResponse(
      Buffer.from(
        `IRN,EWB No,EWB Date\n${'b'.repeat(64)},2710 0868 5556,2026-10-25 11:28:00\n`,
      ),
      'r.csv',
    );
    expect(csv.ewbNo).toBe('271008685556');
    const [bad] = await parseIrpResponse(
      Buffer.from(JSON.stringify({ Irn: 'c'.repeat(64), EwbNo: 12345 })),
    );
    expect(bad.ewbNo).toBeNull();
  });
});
