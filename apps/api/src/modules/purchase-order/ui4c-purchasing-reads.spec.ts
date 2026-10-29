/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await -- a hand-built prisma mock */
// UI-4c purchasing reads: what of a goods receipt is still to bill, what a
// bill still owes, and the Payables "Received, not billed yet" figure (its
// SQL is scoped to the business and the business calendar, folded per
// supplier into one figure in the business currency), plus the service
// wiring (business-wide on the list, one supplier on the detail page, and
// the count of suppliers past due).
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { receiptBilling } from './goods-receipt-core';
import { billSettlement } from './purchase-bill.service';
import { foldToBill, toBillSql, type ToBillRow } from './payables-to-bill';
import { PayablesService } from './payables.service';

const D = (v: string | number) => new Prisma.Decimal(v);
const line = (qty: string, billedQty: string, unitCost: string) => ({
  qty: D(qty),
  billedQty: D(billedQty),
  unitCost: D(unitCost),
});
const receipt = (
  lines: ReturnType<typeof line>[],
  charges: { freight?: string; other?: string; billId?: string | null } = {},
) => ({
  chargesBillId: charges.billId ?? null,
  freightAmount: D(charges.freight ?? '0'),
  otherCharges: D(charges.other ?? '0'),
  lines,
});

describe('receiptBilling (UI-4c)', () => {
  it('nothing billed: none, the goods at the receipt price plus the charges', () => {
    const r = receiptBilling(
      receipt([line('10', '0', '450.5'), line('4', '0', '99.999')], {
        freight: '500',
        other: '20',
      }),
    );
    expect(r.billing).toBe('none');
    // 10 × 450.5 = 4505.00; 4 × 99.999 = 399.996 → 400.00; + 520 charges
    expect(r.unbilled.toFixed(2)).toBe('5425.00');
  });

  it('some lines billed, or only the goods: part', () => {
    expect(
      receiptBilling(receipt([line('10', '10', '1'), line('5', '0', '2')]))
        .billing,
    ).toBe('part');
    const goodsOnly = receiptBilling(
      receipt([line('10', '10', '1')], { freight: '300' }),
    );
    expect(goodsOnly.billing).toBe('part');
    expect(goodsOnly.unbilled.toFixed(2)).toBe('300.00');
  });

  it('charges on a bill but goods not: part, the goods only', () => {
    const r = receiptBilling(
      receipt([line('3', '0', '100')], { freight: '50', billId: 'pb-1' }),
    );
    expect(r.billing).toBe('part');
    expect(r.unbilled.toFixed(2)).toBe('300.00');
  });

  it('every line billed (a tolerance overbill too) and the charges: billed, zero', () => {
    const r = receiptBilling(
      receipt([line('10', '10.2', '5'), line('2', '2', '5')], {
        freight: '40',
        billId: 'pb-2',
      }),
    );
    expect(r.billing).toBe('billed');
    expect(r.unbilled.isZero()).toBe(true);
  });

  it('a receipt without charges and fully billed lines is billed', () => {
    expect(receiptBilling(receipt([line('1', '1', '9')])).billing).toBe(
      'billed',
    );
  });
});

describe('billSettlement (UI-4c)', () => {
  it('a posted bill owes total − returns − paid', () => {
    expect(
      billSettlement({
        status: 'posted',
        totalAmount: D('11800.00'),
        paidAmount: D('5000.00'),
        returns: [{ totalAmount: D('1180.00') }, { totalAmount: D('20.50') }],
      }),
    ).toEqual({
      paidAmount: '5000.00',
      returnedAmount: '1200.50',
      outstanding: '5599.50',
    });
  });

  it('debit notes after it was paid: below zero (the supplier owes it back)', () => {
    expect(
      billSettlement({
        status: 'posted',
        totalAmount: D('1000'),
        paidAmount: D('1000'),
        returns: [{ totalAmount: D('100') }],
      }).outstanding,
    ).toBe('-100.00');
  });

  it('held or cancelled: nothing owed yet (null), paid and returned still said', () => {
    for (const status of ['held', 'cancelled']) {
      expect(
        billSettlement({
          status,
          totalAmount: D('1000'),
          paidAmount: D('0'),
          returns: [],
        }),
      ).toEqual({
        paidAmount: '0.00',
        returnedAmount: '0.00',
        outstanding: null,
      });
    }
  });
});

const row = (r: Partial<ToBillRow>): ToBillRow => ({
  supplier_id: 's1',
  receipts: 0,
  value: '0',
  oldest: null,
  week: 0,
  month: 0,
  older: 0,
  week_value: '0',
  month_value: '0',
  older_value: '0',
  ...r,
});

describe('toBillSql (UI-4c)', () => {
  it('is scoped to the business, today and its time zone, as parameters', () => {
    const sql = toBillSql('biz-1', '2026-10-29', 'Asia/Kolkata', null);
    expect(sql.values).toEqual(['2026-10-29', 'Asia/Kolkata', 'biz-1']);
    expect(sql.text).toContain('r.business_id = $3');
    // The receipt lines join stays on the receipt's own business.
    expect(sql.text).toContain('l.business_id = r.business_id');
    expect(sql.text).not.toContain('supplier_id = $');
  });

  it('one supplier adds its id as a parameter', () => {
    const sql = toBillSql('biz-1', '2026-10-29', 'UTC', 'sup-9');
    expect(sql.values).toEqual(['2026-10-29', 'UTC', 'biz-1', 'sup-9']);
    expect(sql.text).toContain('r.supplier_id = $4');
  });

  it('buckets by days since received on the business calendar (0–6, 7–27, 28+), billable rule as RX-05', () => {
    const sql = toBillSql('b', '2026-10-29', 'Asia/Kolkata', null).text;
    expect(sql).toContain("AT TIME ZONE 'UTC') AT TIME ZONE $2)::date");
    expect(sql).toContain('q.age < 7');
    expect(sql).toContain('q.age >= 7 AND q.age < 28');
    expect(sql).toContain('q.age >= 28');
    expect(sql).toContain('l.qty > l.billed_qty');
    expect(sql).toContain('r.charges_bill_id IS NULL');
  });
});

describe('foldToBill (UI-4c)', () => {
  it('no rows: null (the page says nothing)', () => {
    expect(foldToBill([], 'INR', 'Asia/Kolkata')).toBeNull();
  });

  it('adds the suppliers up, oldest on the business calendar, decimals exact', () => {
    const r = foldToBill(
      [
        row({
          supplier_id: 's1',
          receipts: 2,
          value: '1000.10',
          week: 1,
          week_value: '0.10',
          older: 1,
          older_value: '1000.00',
          // 21:00 UTC on the 1st is the 2nd in India.
          oldest: new Date('2026-09-01T21:00:00Z'),
        }),
        row({
          supplier_id: 's2',
          receipts: 1,
          value: D('0.20'),
          month: 1,
          month_value: D('0.20'),
          oldest: new Date('2026-10-20T05:00:00Z'),
        }),
        row({
          supplier_id: null,
          receipts: 1,
          value: '5',
          week: 1,
          week_value: '5',
        }),
      ],
      'INR',
      'Asia/Kolkata',
    );
    expect(r).toEqual({
      currency: 'INR',
      receipts: 4,
      suppliers: 2,
      value: '1005.30',
      oldest: '2026-09-02',
      thisWeek: { receipts: 2, value: '5.10' },
      thisMonth: { receipts: 1, value: '0.20' },
      older: { receipts: 1, value: '1000.00' },
    });
  });

  it('keeps the business currency it is given (never assumes ₹)', () => {
    expect(
      foldToBill([row({ receipts: 1, value: '10' })], 'AED', 'Asia/Dubai')
        .currency,
    ).toBe('AED');
  });
});

/** A `Prisma.Sql` (the to-bill read), not a tagged template's strings. */
const isSql = (x: unknown): x is Prisma.Sql =>
  typeof x === 'object' && x !== null && !Array.isArray(x) && 'values' in x;

describe('PayablesService to-bill wiring (UI-4c)', () => {
  function setup(toBillRows: ToBillRow[]) {
    const raws: Prisma.Sql[] = [];
    const supplier = {
      id: 'sup-1',
      name: 'Silk Route',
      code: null,
      creditDays: 30,
      status: 'active',
      openingBalance: D(0),
      openingPaid: D(0),
      openingBalanceOn: null,
      createdAt: new Date('2026-04-01T00:00:00Z'),
    };
    const prisma: any = {
      business: {
        findUnique: jest.fn(async () => ({
          timezone: 'Asia/Kolkata',
          currency: 'INR',
        })),
      },
      supplier: {
        findMany: jest.fn(async () => [supplier]),
        findFirst: jest.fn(async ({ where }: any) =>
          where.businessId === 'biz-1' && where.id === 'sup-1'
            ? { ...supplier, bankAccountLast4: null }
            : null,
        ),
      },
      // Tagged-template calls (aggregates) come as (strings, ...values);
      // the to-bill read comes as one Prisma.Sql.
      $queryRaw: jest.fn(async (first: any, ...rest: any[]) => {
        if (isSql(first)) {
          raws.push(first);
          return toBillRows;
        }
        const text = (first as string[]).join('?');
        if (text.includes('FROM "purchase_bills" b')) {
          // One posted bill, 10 days past due.
          return [
            {
              id: 'pb-1',
              supplier_id: 'sup-1',
              number: 1,
              supplier_invoice_no: 'SR/1',
              supplier_invoice_date: new Date('2026-08-01T00:00:00Z'),
              due_date: new Date('2026-08-31T00:00:00Z'),
              total_amount: D('1000'),
              paid_amount: D('0'),
              returned: D('0'),
            },
          ];
        }
        if (text.includes('FROM "purchase_bills"')) {
          return [{ supplier_id: 'sup-1', total: D('1000') }];
        }
        void rest;
        return [];
      }),
    };
    return {
      service: new PayablesService(prisma, {} as never, {} as never),
      raws,
    };
  }

  it('the list carries the business-wide figure and counts suppliers past due', async () => {
    const s = setup([
      row({ receipts: 3, value: '2200', week: 3, week_value: '2200' }),
    ]);
    const r = await s.service.list('biz-1', { limit: 25, offset: 0 });
    expect(r.toBill).toMatchObject({
      receipts: 3,
      value: '2200.00',
      currency: 'INR',
    });
    expect(r.totals[0]).toMatchObject({ suppliers: 1, suppliersOverdue: 1 });
    expect(s.raws).toHaveLength(1);
    expect(s.raws[0].values).toEqual([
      expect.any(String),
      'Asia/Kolkata',
      'biz-1',
    ]);
  });

  it('a search does not narrow it (it is the whole business), nothing to bill is null', async () => {
    const s = setup([]);
    const r = await s.service.list('biz-1', {
      q: 'nothing matches',
      limit: 25,
      offset: 0,
    });
    expect(r.toBill).toBeNull();
    expect(s.raws[0].values).toContain('biz-1');
  });

  it('the supplier page reads only that supplier', async () => {
    const s = setup([row({ supplier_id: 'sup-1', receipts: 1, value: '50' })]);
    const r = await s.service.supplierDetail('biz-1', 'sup-1');
    expect(r.toBill).toMatchObject({
      receipts: 1,
      value: '50.00',
      suppliers: 1,
    });
    expect(s.raws[0].values).toEqual([
      expect.any(String),
      'Asia/Kolkata',
      'biz-1',
      'sup-1',
    ]);
  });
});
