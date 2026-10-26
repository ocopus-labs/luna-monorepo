import { Prisma } from '@prisma/client';
import { totals, type DesiredEntry } from '../journal-math';
import { projectTransfer, type TransferSnapshot } from './transfer-projection';

const TZ = 'Asia/Kolkata';
const SRC = '11111111-1111-4111-8111-111111111111';
const DST = '22222222-2222-4222-8222-222222222222';
const at = (s: string) => new Date(`${s}+05:30`);
const src = { businessId: SRC, currency: 'INR', timeZone: TZ };
const dst = { businessId: DST, currency: 'INR', timeZone: TZ };

function net(entries: DesiredEntry[]): Record<string, string> {
  const m = new Map<string, Prisma.Decimal>();
  for (const e of entries) {
    const t = totals(e.lines);
    expect(t.debit.toFixed(2)).toBe(t.credit.toFixed(2));
    for (const l of e.lines) {
      m.set(
        l.account.code,
        (m.get(l.account.code) ?? new Prisma.Decimal(0))
          .plus(l.debit)
          .minus(l.credit),
      );
    }
  }
  return Object.fromEntries(
    [...m].filter(([, v]) => !v.isZero()).map(([k, v]) => [k, v.toFixed(2)]),
  );
}

const B_DST = `inter_branch.${DST}`;
const B_SRC = `inter_branch.${SRC}`;

/** ₹1,000 sent; received ₹600 then ₹300; ₹50 damaged, ₹50 short. */
const challan: TransferSnapshot = {
  id: 't1',
  businessId: SRC,
  toBusinessId: DST,
  fromName: 'Pune',
  toName: 'Mumbai',
  documentKind: 'challan',
  challanNumber: 'INV2627/T000001',
  challanDate: new Date('2026-10-20T00:00:00Z'),
  invoiceNumber: null,
  invoiceDate: null,
  dispatchedAt: at('2026-10-20T10:00:00'),
  closedAt: at('2026-10-22T10:00:00'),
  itcBookedAt: null,
  valueSent: '1000.00',
  taxableValue: 0,
  invoiceTotal: 0,
  creditNoteTaxable: 0,
  creditNoteTotal: 0,
  creditNoteNumber: null,
  creditNoteDate: null,
  valueDamaged: '50.00',
  valueExcess: 0,
  valueRounding: 0,
  lines: [],
  receipts: [
    { id: 'r1', receivedAt: at('2026-10-21T10:00:00'), value: '600.00' },
    { id: 'r2', receivedAt: at('2026-10-22T10:00:00'), value: '300.00' },
  ],
  stockRows: [],
};
const srcRows = [{ value: '-1000.00' }];
const dstRows = [{ value: '600.00' }, { value: '300.00' }];

describe('projectTransfer: challan (RX-29)', () => {
  it('source: stock → in transit at dispatch, transit → branch as it is received, transit 0 on close', () => {
    const e = projectTransfer({ ...challan, stockRows: srcRows }, src);
    expect(e.map((x) => x.documentDate)).toEqual([
      '2026-10-20',
      '2026-10-21',
      '2026-10-22',
      '2026-10-22',
    ]);
    expect(net(e)).toEqual({ inventory: '-1000.00', [B_DST]: '1000.00' });
    // While open: the unreceived part sits in transit.
    const open = projectTransfer(
      {
        ...challan,
        closedAt: null,
        receipts: challan.receipts.slice(0, 1),
        stockRows: srcRows,
      },
      src,
    );
    expect(net(open)).toEqual({
      inventory: '-1000.00',
      stock_in_transit: '400.00',
      [B_DST]: '600.00',
    });
  });

  it('destination: stock in per receipt; the loss on close; branch accounts net to zero across the pair', () => {
    const d = projectTransfer({ ...challan, stockRows: dstRows }, dst);
    expect(net(d)).toEqual({
      inventory: '900.00',
      transit_loss: '100.00',
      [B_SRC]: '-1000.00',
    });
    const s = net(projectTransfer({ ...challan, stockRows: srcRows }, src));
    expect(new Prisma.Decimal(s[B_DST]).plus(net(d)[B_SRC]).toFixed(2)).toBe(
      '0.00',
    );
  });

  it('excess received: the destination gains, the source clears transit the other way', () => {
    const t = {
      ...challan,
      valueDamaged: 0,
      valueExcess: '100.00',
      receipts: [
        { id: 'r1', receivedAt: at('2026-10-21T10:00:00'), value: '1100.00' },
      ],
    };
    const d = net(
      projectTransfer({ ...t, stockRows: [{ value: '1100.00' }] }, dst),
    );
    expect(d).toEqual({
      inventory: '1100.00',
      transit_loss: '-100.00',
      [B_SRC]: '-1000.00',
    });
    const s = net(projectTransfer({ ...t, stockRows: srcRows }, src));
    expect(s).toEqual({ inventory: '-1000.00', [B_DST]: '1000.00' });
  });

  it('the destination stock leg is the rows (the last receipt takes any difference)', () => {
    const d = net(
      projectTransfer(
        { ...challan, stockRows: [{ value: '600.00' }, { value: '300.01' }] },
        dst,
      ),
    );
    expect(d.inventory).toBe('900.01');
    expect(d[B_SRC]).toBe('-1000.00');
  });

  it('not dispatched, or a third business: nothing', () => {
    expect(projectTransfer({ ...challan, dispatchedAt: null }, src)).toEqual(
      [],
    );
    expect(
      projectTransfer(challan, {
        ...src,
        businessId: '33333333-3333-4333-8333-333333333333',
      }),
    ).toEqual([]);
  });
});

describe('projectTransfer: invoice (RX-29)', () => {
  // Cost ₹1,000 at WAC, invoice at cost + 10 % = ₹1,100 + IGST 5 % = ₹1,155.
  // ₹100 cost short (credit note ₹110 + ₹5.50), ₹50 cost damaged.
  const inv: TransferSnapshot = {
    ...challan,
    documentKind: 'invoice',
    challanNumber: null,
    challanDate: null,
    invoiceNumber: 'INV2627/B000001',
    invoiceDate: new Date('2026-10-20T00:00:00Z'),
    itcBookedAt: at('2026-10-22T10:00:00'),
    taxableValue: '1100.00',
    invoiceTotal: '1155.00',
    creditNoteTaxable: '110.00',
    creditNoteTotal: '115.50',
    valueDamaged: '50.00',
    lines: [
      {
        gstRate: 5,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: '55.00',
        cnCgst: 0,
        cnSgst: 0,
        cnIgst: '5.50',
      },
    ],
    receipts: [
      { id: 'r1', receivedAt: at('2026-10-22T10:00:00'), value: '850.00' },
    ],
  };
  const dRows = [{ value: '850.00' }];

  it('source: a deemed sale (branch receivable, sales, output IGST) and its cost at WAC', () => {
    const e = projectTransfer({ ...inv, stockRows: srcRows }, src);
    expect(e).toHaveLength(1);
    expect(e[0].sourceType).toBe('transfer_invoice');
    expect(net(e)).toEqual({
      [B_DST]: '1155.00',
      'sales.branch_transfer': '-1100.00',
      'tax.output.igst.5': '-55.00',
      cogs: '1000.00',
      inventory: '-1000.00',
    });
  });

  it('source: the credit note once issued', () => {
    const e = projectTransfer(
      {
        ...inv,
        creditNoteNumber: 'INV2627/C000001',
        creditNoteDate: new Date('2026-10-23T00:00:00Z'),
        stockRows: srcRows,
      },
      src,
    );
    expect(e[1].documentDate).toBe('2026-10-23');
    expect(net([e[1]])).toEqual({
      'sales_returns.branch_transfer': '110.00',
      'tax.output.igst.5': '5.50',
      [B_DST]: '-115.50',
    });
  });

  it('destination: stock at cost, ITC net of the credit, damaged to transit loss, margin to price difference; nets with the source once the credit note is issued', () => {
    const d = projectTransfer({ ...inv, stockRows: dRows }, dst);
    const n = net(d);
    expect(n).toEqual({
      inventory: '850.00',
      'tax.input.igst.5': '49.50',
      transit_loss: '50.00',
      branch_transfer_margin: '90.00',
      [B_SRC]: '-1039.50',
    });
    const s = net(
      projectTransfer(
        {
          ...inv,
          creditNoteNumber: 'INV2627/C000001',
          creditNoteDate: new Date('2026-10-23T00:00:00Z'),
          stockRows: srcRows,
        },
        src,
      ),
    );
    expect(new Prisma.Decimal(s[B_DST]).plus(n[B_SRC]).toFixed(2)).toBe('0.00');
  });

  it('at WAC with nothing short the price difference is zero', () => {
    const wac = {
      ...inv,
      taxableValue: '1000.00',
      invoiceTotal: '1050.00',
      creditNoteTaxable: 0,
      creditNoteTotal: 0,
      valueDamaged: 0,
      lines: [{ ...inv.lines[0], igstAmount: '50.00', cnIgst: 0 }],
      receipts: [
        { id: 'r1', receivedAt: at('2026-10-22T10:00:00'), value: '1000.00' },
      ],
      stockRows: [{ value: '1000.00' }],
    };
    const n = net(projectTransfer(wac, dst));
    expect(n.branch_transfer_margin).toBeUndefined();
    expect(n[B_SRC]).toBe('-1050.00');
  });

  it('destination before close: only the stock received, no ITC yet', () => {
    const n = net(
      projectTransfer(
        { ...inv, closedAt: null, itcBookedAt: null, stockRows: dRows },
        dst,
      ),
    );
    expect(n).toEqual({ inventory: '850.00', [B_SRC]: '-850.00' });
  });
});
