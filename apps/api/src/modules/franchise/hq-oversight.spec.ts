/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return -- hand-built Prisma mock */
jest.mock('src/lib/billing', () => {
  const actual: Record<string, unknown> = jest.requireActual('src/lib/billing');
  return { ...actual, outletCoverage: jest.fn() };
});

import { Prisma } from '@prisma/client';
import { outletCoverage } from 'src/lib/billing';
import { PayablesService } from 'src/modules/purchase-order';
import { HqOversightService } from './hq-oversight.service';
import { hqOutletRoles } from './hq-outlet-access';
import {
  aggregateHqTransfers,
  transitAgeingBucket,
  type HqTransferDbRow,
  type HqTransferOutletCtx,
} from './hq-transfers';
import {
  aggregateHqPurchasing,
  outletPayables,
  payableMaps,
} from './hq-purchasing';

/**
 * RX-43 HQ oversight: transfer aggregation (parity with each outlet's own
 * transfer list, joins, windows, ageing, currency, money stripping), the
 * purchasing view (payables parity with the outlet's own Payables totals),
 * and the tenant scope over a hand-built Prisma (area managers, uncovered
 * and console-only outlets never read).
 */

const NOW = new Date('2026-10-25T06:30:00Z'); // 12:00 IST
const IST = 'Asia/Kolkata';
const D = (s: string) => new Date(s);

function ctx(
  id: string,
  o: Partial<HqTransferOutletCtx> = {},
): HqTransferOutletCtx {
  return {
    businessId: id,
    name: id.toUpperCase(),
    kind: 'store',
    currency: 'INR',
    coverage: 'covered',
    graceUntil: null,
    link: { type: 'retail', slug: id },
    timeZone: IST,
    visibleFrom: D('2026-01-01T00:00:00Z'),
    since: D('2026-09-25T18:30:00Z'), // 30 local days back
    ...o,
  };
}

function row(o: Partial<HqTransferDbRow> & { id: string }): HqTransferDbRow {
  return {
    business_id: 'wh',
    to_business_id: 'st',
    status: 'requested',
    document_kind: 'challan',
    challan_number: null,
    invoice_number: null,
    created_at: D('2026-10-20T05:00:00Z'),
    dispatched_at: null,
    closed_at: null,
    value_sent: '0',
    value_received: '0',
    value_short: '0',
    value_excess: '0',
    value_damaged: '0',
    remaining_value: '0',
    discrepancy: false,
    line_count: 2,
    ...o,
  };
}

const ROWS: HqTransferDbRow[] = [
  row({ id: 't-req', status: 'requested' }),
  row({ id: 't-app', status: 'approved' }),
  row({
    id: 't-road',
    status: 'in_transit',
    challan_number: 'WH2627/T000001',
    dispatched_at: D('2026-10-20T05:00:00Z'), // 5 local days ago
    value_sent: '3450.00',
    remaining_value: '3450.00',
  }),
  row({
    id: 't-part',
    status: 'partially_received',
    dispatched_at: D('2026-10-05T05:00:00Z'), // 20 days
    value_sent: '1000.00',
    remaining_value: '400.00',
  }),
  row({
    id: 't-recv',
    status: 'received',
    dispatched_at: D('2026-10-01T05:00:00Z'),
    closed_at: D('2026-10-10T05:00:00Z'),
    value_sent: '3450.00',
    value_received: '2800.00',
    value_short: '350.00',
    value_damaged: '300.00',
    discrepancy: true,
  }),
  // Closed before the window: not counted anywhere.
  row({
    id: 't-old',
    status: 'received',
    dispatched_at: D('2026-08-01T05:00:00Z'),
    closed_at: D('2026-08-05T05:00:00Z'),
    value_received: '999.00',
  }),
  // Going the other way, store → warehouse.
  row({
    id: 't-back',
    business_id: 'st',
    to_business_id: 'wh',
    status: 'in_transit',
    dispatched_at: D('2026-10-24T05:00:00Z'),
    value_sent: '100.00',
    remaining_value: '100.00',
  }),
];

/** What an outlet's own transfer list counts (`TransferService.list`). */
const own = (id: string, statuses: string[]) =>
  ROWS.filter(
    (r) =>
      (r.business_id === id || r.to_business_id === id) &&
      statuses.includes(r.status),
  ).length;

const agg = (over: Partial<Parameters<typeof aggregateHqTransfers>[0]> = {}) =>
  aggregateHqTransfers({
    rows: ROWS,
    outlets: [ctx('wh', { kind: 'warehouse' }), ctx('st')],
    parties: new Map(),
    money: true,
    now: NOW,
    state: 'open',
    limit: 50,
    offset: 0,
    ...over,
  });

describe('aggregateHqTransfers', () => {
  it('per-outlet counts match each outlet’s own transfer list', () => {
    const a = agg();
    const [wh, st] = a.outlets;
    expect(wh.requested + st.requested).toBe(2 * own('wh', ['requested']));
    expect(wh.awaitingDispatch).toBe(own('wh', ['approved']));
    expect(st.awaitingDispatch).toBe(0);
    expect(st.inTransitIn + st.inTransitOut).toBe(
      own('st', ['in_transit', 'partially_received']),
    );
    expect(wh.inTransitIn + wh.inTransitOut).toBe(
      own('wh', ['in_transit', 'partially_received']),
    );
    expect(st.inTransitIn).toBe(2);
    expect(st.inTransitInValue).toBe('3850.00');
    expect(wh.inTransitOutValue).toBe('3850.00');
    expect(wh.inTransitIn).toBe(1);
    expect(st.oldestInTransitDays).toBe(20);
    // In the window only (t-old is out); the discrepancy valued.
    expect(st.received).toBe(1);
    expect(st.receivedValue).toBe('2800.00');
    expect(st.discrepancies).toBe(1);
    expect(st.shortValue).toBe('350.00');
    expect(st.damagedValue).toBe('300.00');
    expect(wh.received).toBe(0);
  });

  it('summary counts each transfer once; ageing by local days at the destination', () => {
    const a = agg();
    expect(a.summary).toMatchObject({
      requested: 2,
      inTransit: 3,
      received: 1,
      discrepancies: 1,
    });
    const age = Object.fromEntries(
      a.summary.ageing.map((x) => [x.bucket, x.count]),
    );
    expect(age).toEqual({ d0_2: 1, d3_7: 1, d8_14: 0, d15_plus: 1 });
    expect(a.currencies).toHaveLength(1);
    expect(a.currencies[0]).toMatchObject({
      currency: 'INR',
      inTransit: 3,
      inTransitValue: '3950.00',
      receivedValue: '2800.00',
      shortValue: '350.00',
    });
  });

  it('lists open transfers oldest first, closed ones newest first', () => {
    expect(agg().transfers.map((t) => t.id)).toEqual([
      't-part',
      't-app',
      't-req',
      't-road',
      't-back',
    ]);
    const road = agg({ state: 'in_transit' }).transfers.find(
      (t) => t.id === 't-road',
    );
    expect(road).toMatchObject({
      documentNumber: 'WH2627/T000001',
      daysInTransit: 5,
      ageing: 'd3_7',
      valueInTransit: '3450.00',
      openAt: { type: 'retail', slug: 'st' },
    });
    expect(agg({ state: 'discrepancy' }).transfers.map((t) => t.id)).toEqual([
      't-recv',
    ]);
    const page = agg({ limit: 2, offset: 2 });
    expect(page.total).toBe(5);
    expect(page.transfers.map((t) => t.id)).toEqual(['t-req', 't-road']);
  });

  it('an area manager’s scope: the other side is named, never counted', () => {
    const a = agg({
      outlets: [ctx('st')],
      parties: new Map([
        [
          'wh',
          { name: 'DC', kind: 'warehouse', currency: 'INR', timeZone: IST },
        ],
      ]),
    });
    expect(a.outlets.map((o) => o.businessId)).toEqual(['st']);
    const t = a.transfers.find((x) => x.id === 't-req');
    expect(t.from).toEqual({ businessId: 'wh', name: 'DC', kind: 'warehouse' });
    // Requested: the warehouse approves, but the caller can't open it there.
    expect(t.openAt).toEqual({ type: 'retail', slug: 'st' });
  });

  it('a transfer from before the outlet joined counts only for the other side', () => {
    const a = agg({
      outlets: [
        ctx('wh', { kind: 'warehouse' }),
        ctx('st', { visibleFrom: D('2026-10-21T00:00:00Z') }),
      ],
    });
    const [wh, st] = a.outlets;
    // t-road was dispatched before the store joined: the warehouse still counts it.
    expect(wh.inTransitOut).toBe(2);
    expect(st.inTransitIn).toBe(0);
    expect(st.received).toBe(0);
    expect(a.summary.inTransit).toBe(3);
  });

  it('without revenue visibility: counts only', () => {
    const a = agg({ money: false });
    expect(a.currencies).toEqual([]);
    expect(a.outlets[1].inTransitInValue).toBeNull();
    expect(a.outlets[1].shortValue).toBeNull();
    expect(a.transfers.every((t) => t.valueSent === null)).toBe(true);
    expect(a.summary.inTransit).toBe(3);
  });

  it('values stay in each source’s currency', () => {
    const a = agg({
      outlets: [
        ctx('wh', { kind: 'warehouse' }),
        ctx('st'),
        ctx('dxb', { currency: 'AED', timeZone: 'Asia/Dubai' }),
      ],
      rows: [
        ...ROWS,
        row({
          id: 't-aed',
          business_id: 'dxb',
          to_business_id: 'dxb2',
          status: 'in_transit',
          dispatched_at: D('2026-10-24T05:00:00Z'),
          remaining_value: '50.00',
        }),
        // AED goods on their way to the INR store.
        row({
          id: 't-aed-st',
          business_id: 'dxb',
          to_business_id: 'st',
          status: 'in_transit',
          dispatched_at: D('2026-10-24T05:00:00Z'),
          remaining_value: '70.00',
        }),
      ],
    });
    expect(a.currencies.map((c) => [c.currency, c.inTransitValue])).toEqual([
      ['AED', '120.00'],
      ['INR', '3950.00'],
    ]);
    // The INR store counts the AED transfer but never adds AED into its INR value.
    const st = a.outlets.find((o) => o.businessId === 'st');
    expect(st.inTransitIn).toBe(3);
    expect([st.currency, st.inTransitInValue]).toEqual(['INR', '3850.00']);
    const dxb = a.outlets.find((o) => o.businessId === 'dxb');
    expect([dxb.currency, dxb.inTransitOutValue]).toEqual(['AED', '120.00']);
  });

  it('buckets', () => {
    expect([0, 2, 3, 7, 8, 14, 15, 90].map(transitAgeingBucket)).toEqual([
      'd0_2',
      'd0_2',
      'd3_7',
      'd3_7',
      'd8_14',
      'd8_14',
      'd15_plus',
      'd15_plus',
    ]);
  });
});

// ── Purchasing: parity with the outlet's own Payables ───────────────────

const SUPPLIERS = [
  {
    id: 's-1',
    name: 'Tiruppur Knits',
    code: null,
    creditDays: 30,
    status: 'active',
    openingBalance: new Prisma.Decimal('5000'),
    openingPaid: new Prisma.Decimal('1000'),
    openingBalanceOn: D('2026-08-01'),
    createdAt: D('2026-07-01T00:00:00Z'),
  },
  {
    id: 's-2',
    name: 'Surat Silks',
    code: 'SS',
    creditDays: 15,
    status: 'active',
    openingBalance: new Prisma.Decimal('0'),
    openingPaid: new Prisma.Decimal('0'),
    openingBalanceOn: null,
    createdAt: D('2026-09-01T00:00:00Z'),
  },
  {
    id: 's-3',
    name: 'Idle',
    code: null,
    creditDays: null,
    status: 'inactive',
    openingBalance: new Prisma.Decimal('0'),
    openingPaid: new Prisma.Decimal('0'),
    openingBalanceOn: null,
    createdAt: D('2026-09-01T00:00:00Z'),
  },
];
const BILLED = [
  { supplier_id: 's-1', total: new Prisma.Decimal('12000') },
  { supplier_id: 's-2', total: new Prisma.Decimal('8000') },
];
const NOTES = [
  {
    supplier_id: 's-2',
    total: new Prisma.Decimal('500'),
    unbilled: new Prisma.Decimal('200'),
  },
];
const PAID = [
  {
    supplier_id: 's-1',
    total: new Prisma.Decimal('7000'),
    advance: new Prisma.Decimal('0'),
  },
  {
    supplier_id: 's-2',
    total: new Prisma.Decimal('9000'),
    advance: new Prisma.Decimal('1500'),
  },
];
const OPEN = [
  {
    id: 'pb-1',
    supplier_id: 's-1',
    number: 1,
    supplier_invoice_no: 'TK-1',
    supplier_invoice_date: D('2026-08-10'),
    due_date: D('2026-09-09'),
    total_amount: new Prisma.Decimal('12000'),
    paid_amount: new Prisma.Decimal('6000'),
    returned: new Prisma.Decimal('0'),
  },
  {
    id: 'pb-2',
    supplier_id: 's-2',
    number: 2,
    supplier_invoice_date: D('2026-10-15'),
    supplier_invoice_no: 'SS-9',
    due_date: D('2026-10-30'),
    total_amount: new Prisma.Decimal('8000'),
    paid_amount: new Prisma.Decimal('7500'),
    returned: new Prisma.Decimal('300'),
  },
];

describe('HQ purchasing payables = the outlet’s own Payables totals', () => {
  it('outletPayables equals PayablesService.list totals', async () => {
    jest.useFakeTimers({ now: NOW });
    try {
      // UI-4c: the list also reads receipts still to bill (none here).
      const raws = [BILLED, NOTES, PAID, OPEN, []];
      const prisma: any = {
        business: {
          findUnique: jest.fn(async () => ({ timezone: IST, currency: 'INR' })),
        },
        supplier: { findMany: jest.fn(async () => SUPPLIERS) },
        $queryRaw: jest.fn(async () => raws.shift()),
      };
      const list = await new PayablesService(
        prisma,
        {} as never,
        {} as never,
      ).list('st', { limit: 50, offset: 0 });
      const t = list.totals[0];
      const b = 'st';
      const maps = payableMaps({
        billed: BILLED.map((r) => ({ business_id: b, ...r, extra: '0' })),
        notes: NOTES.map((r) => ({
          business_id: b,
          supplier_id: r.supplier_id,
          total: r.total,
          extra: r.unbilled,
        })),
        paid: PAID.map((r) => ({
          business_id: b,
          supplier_id: r.supplier_id,
          total: r.total,
          extra: r.advance,
        })),
        openBills: OPEN.map((r) => ({ business_id: b, ...r })),
      });
      const mine = outletPayables(
        { businessId: b, timeZone: IST },
        {
          suppliers: SUPPLIERS.map((s) => ({
            business_id: b,
            id: s.id,
            opening_balance: s.openingBalance,
            opening_paid: s.openingPaid,
            opening_balance_on: s.openingBalanceOn,
            created_at: s.createdAt,
          })),
          ...maps,
        },
        NOW,
      );
      expect(mine.balance.toFixed(2)).toBe(t.balance);
      expect(mine.open.toFixed(2)).toBe(t.open);
      expect(mine.credit.toFixed(2)).toBe(t.credit);
      expect(mine.overdue.toFixed(2)).toBe(t.overdue);
      for (const k of Object.keys(t.ageing) as (keyof typeof t.ageing)[]) {
        expect(mine.buckets[k].toFixed(2)).toBe(t.ageing[k]);
      }
      expect(mine.advances.toFixed(2)).toBe('1500.00');
      expect(mine.suppliersOwed).toBe(1);
      expect(mine.suppliersOverdue).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('aggregates per currency; counts only without money', () => {
    const outlet = (id: string, currency: string) => ({
      ...ctx(id, { currency }),
    });
    const base = {
      outlets: [outlet('a', 'INR'), outlet('b', 'INR'), outlet('c', 'AED')],
      pos: [
        {
          business_id: 'a',
          drafts: 1,
          awaiting: 1,
          open: 3,
          overdue: 1,
          open_value: '1000.50',
        },
        {
          business_id: 'c',
          drafts: 0,
          awaiting: 0,
          open: 1,
          overdue: 0,
          open_value: '20',
        },
      ],
      receipts: [
        {
          business_id: 'b',
          receipts: 2,
          value: '450.25',
          oldest: D('2026-10-01T20:00:00Z'),
        },
      ],
      suppliers: [
        {
          business_id: 'a',
          id: 's',
          opening_balance: '100',
          opening_paid: '0',
          opening_balance_on: D('2026-10-20'),
          created_at: D('2026-10-01T00:00:00Z'),
        },
      ],
      billed: [],
      notes: [],
      paid: [],
      openBills: [],
      now: NOW,
    };
    const m = aggregateHqPurchasing({ ...base, money: true });
    expect(
      m.currencies.map((c) => [
        c.currency,
        c.outlets,
        c.openPoValue,
        c.balance,
      ]),
    ).toEqual([
      ['AED', 1, '20.00', '0.00'],
      ['INR', 2, '1000.50', '100.00'],
    ]);
    expect(m.outlets[1]).toMatchObject({
      receiptsToBill: 2,
      receiptsToBillValue: '450.25',
      oldestReceiptToBill: '2026-10-02',
    });
    expect(m.outlets[0].ageing?.d0_30).toBe('100.00');
    const c = aggregateHqPurchasing({ ...base, money: false });
    expect(c.currencies).toEqual([]);
    expect(c.outlets[0]).toMatchObject({
      openPos: 3,
      awaitingApproval: 1,
      overduePos: 1,
      suppliersOwed: 1,
      openPoValue: null,
      balance: null,
      ageing: null,
    });
  });

  // UI-4a breakdowns (fixture `breakdownInput` below the describe).
  it('POs by state and receipts by age add up to each currency’s figures', () => {
    const m = aggregateHqPurchasing({ ...breakdownInput(), money: true });
    // Sorted by currency code: AED, then INR.
    const [aed, inr] = m.currencies;
    expect([aed.currency, inr.currency]).toEqual(['AED', 'INR']);
    expect(inr.posByState).toEqual({
      awaiting: '100.00',
      sent: '250.00',
      partlyReceived: '300.00',
      late: '400.00',
    });
    const sum = (o: object) =>
      Object.values(o as Record<string, string>).reduce(
        (t, v) => t + Number(v),
        0,
      );
    expect(sum(inr.posByState)).toBe(Number(inr.openPoValue));
    expect(inr.receiptsByAge).toEqual({
      thisWeek: '110.00',
      weeks1to4: '200.00',
      older: '300.00',
    });
    expect(sum(inr.receiptsByAge)).toBe(Number(inr.receiptsToBillValue));
    // Never summed across currencies.
    expect(aed.posByState.late).toBe('20.00');
    expect(aed.receiptsByAge.thisWeek).toBe('0.00');
  });

  it('advances paid over 30 days ago, per outlet and per currency', () => {
    const m = aggregateHqPurchasing({ ...breakdownInput(), money: true });
    const inr = m.currencies[1];
    expect(inr.advances).toBe('500.00');
    expect(inr.advancesOver30Days).toBe('300.00');
    expect(m.outlets[0]).toMatchObject({
      posByState: { awaiting: 1, sent: 1, partlyReceived: 1, late: 1 },
      receiptsByAge: { thisWeek: 1, weeks1to4: 1, older: 1 },
      advancesOver30Days: '300.00',
    });
  });

  it('counts-only roles keep the count parts and lose every money part', () => {
    const c = aggregateHqPurchasing({ ...breakdownInput(), money: false });
    expect(c.currencies).toEqual([]);
    expect(c.outlets[0]).toMatchObject({
      posByState: { awaiting: 1, sent: 1, partlyReceived: 1, late: 1 },
      receiptsByAge: { thisWeek: 1, weeks1to4: 1, older: 1 },
      advancesOver30Days: null,
    });
    // A row without the new columns reads as zero.
    const bare = aggregateHqPurchasing({
      ...breakdownInput(),
      pos: [],
      receipts: [],
      paid: [],
      money: true,
    });
    expect(bare.outlets[0].posByState).toEqual({
      awaiting: 0,
      sent: 0,
      partlyReceived: 0,
      late: 0,
    });
    expect(bare.currencies[1].advancesOver30Days).toBe('0.00');
  });
});

/** UI-4a: a PO row with every breakdown column (counts, then values). */
function poRow(
  id: string,
  [awaiting, sent, partly, late]: number[],
  [aw, se, pa, la]: string[],
) {
  const open = awaiting + sent + partly + late;
  const value = [aw, se, pa, la].reduce((t, v) => t + Number(v), 0);
  return {
    business_id: id,
    drafts: 0,
    awaiting,
    open,
    overdue: late,
    sent,
    partly,
    open_value: value.toFixed(2),
    awaiting_value: aw,
    sent_value: se,
    partly_value: pa,
    late_value: la,
  };
}

/** UI-4a: a receipts row by age (counts, then values). */
function receiptRow(id: string, [week, month, older]: number[], v: string[]) {
  return {
    business_id: id,
    receipts: week + month + older,
    value: v.reduce((t, x) => t + Number(x), 0).toFixed(2),
    oldest: D('2026-09-01T00:00:00Z'),
    week,
    month,
    older,
    week_value: v[0],
    month_value: v[1],
    older_value: v[2],
  };
}

/** UI-4a: three outlets (two INR, one AED) with every breakdown column set. */
function breakdownInput() {
  const outlet = (id: string, currency: string) => ({
    ...ctx(id, { currency }),
  });
  return {
    outlets: [outlet('a', 'INR'), outlet('b', 'INR'), outlet('c', 'AED')],
    pos: [
      poRow('a', [1, 1, 1, 1], ['100.00', '200.00', '300.00', '400.00']),
      poRow('b', [0, 1, 0, 0], ['0', '50.00', '0', '0']),
      poRow('c', [0, 0, 0, 1], ['0', '0', '0', '20']),
    ],
    receipts: [
      receiptRow('a', [1, 1, 1], ['100.00', '200.00', '300.00']),
      receiptRow('b', [1, 0, 0], ['10.00', '0', '0']),
    ],
    suppliers: [
      {
        business_id: 'a',
        id: 's',
        opening_balance: '0',
        opening_paid: '0',
        opening_balance_on: D('2026-10-01'),
        created_at: D('2026-10-01T00:00:00Z'),
      },
    ],
    billed: [],
    notes: [],
    paid: [
      {
        business_id: 'a',
        supplier_id: 's',
        total: '500',
        extra: '500',
        old_extra: '300',
      },
    ],
    openBills: [],
    now: NOW,
  };
}

// ── Tenant scope through the service ────────────────────────────────────

type Raw = { text: string; values: unknown[] };
const sqlOf = (args: unknown[]): Raw => {
  const [first] = args as [{ sql: string; values: unknown[] }];
  return { text: first.sql, values: first.values };
};
const bound = (calls: Raw[]) =>
  calls.flatMap((c) => c.values.flatMap((v) => (Array.isArray(v) ? v : [v])));

const OUTLETS = [
  { id: 'b-and', name: 'Andheri', relation: 'company', hqAccess: 'manager' },
  {
    id: 'b-wh',
    name: 'DC',
    relation: 'company',
    hqAccess: 'manager',
    kind: 'warehouse',
  },
  { id: 'b-pune', name: 'Pune', relation: 'franchisee', hqAccess: 'console' },
  { id: 'b-unc', name: 'Uncovered', relation: 'company', hqAccess: 'manager' },
];

function makeService(opts: { areaOutlets?: string[]; role?: string } = {}) {
  const calls: Raw[] = [];
  const businesses = OUTLETS.map((o) => ({
    id: o.id,
    name: o.name,
    slug: o.id,
    type: 'retail',
    status: 'active',
    businessKind: o.kind ?? 'store',
    currency: 'INR',
    timezone: IST,
    franchiseRelation: o.relation,
    hqAccess: o.hqAccess,
    franchiseJoinedAt: D('2026-01-01T00:00:00Z'),
  }));
  const prisma: any = {
    franchise: { findUnique: jest.fn(async () => ({ status: 'active' })) },
    franchiseUser: {
      findFirst: jest.fn(async () => ({
        id: 'fu',
        role: opts.role ?? 'franchise_owner',
      })),
    },
    franchiseUserOutlet: {
      findMany: jest.fn(async () =>
        (opts.areaOutlets ?? []).map((businessId) => ({ businessId })),
      ),
    },
    business: {
      findMany: jest.fn(async ({ where }: any) =>
        businesses.filter((b) => !where.id?.in || where.id.in.includes(b.id)),
      ),
    },
    businessUser: { findMany: jest.fn(async () => []) },
    $queryRaw: jest.fn(async (...args: unknown[]) => {
      calls.push(sqlOf(args));
      return [];
    }),
  };
  return { service: new HqOversightService(prisma), prisma, calls };
}

beforeEach(() => {
  (outletCoverage as jest.Mock).mockReset();
  (outletCoverage as jest.Mock).mockImplementation(
    async (_p, ids: string[]) =>
      new Map(
        ids.map((id) => [
          id,
          { state: id === 'b-unc' ? 'uncovered' : 'covered', graceUntil: null },
        ]),
      ),
  );
});

describe('HqOversightService tenant scope', () => {
  it('transfers: reads only reportable outlets; the uncovered one is named only', async () => {
    const { service, calls } = makeService();
    const out = await service.transfers('f', 'u', {}, NOW);
    expect(bound(calls)).not.toContain('b-unc');
    expect(bound(calls)).toEqual(
      expect.arrayContaining(['b-and', 'b-wh', 'b-pune']),
    );
    expect(out.outlets.map((o) => o.businessId)).toEqual([
      'b-and',
      'b-wh',
      'b-pune',
    ]);
    expect(out.notCovered).toEqual([
      { businessId: 'b-unc', name: 'Uncovered' },
    ]);
  });

  it('an area manager reads only its outlets, and a forged id reads nothing', async () => {
    const { service, calls } = makeService({
      role: 'area_manager',
      areaOutlets: ['b-and'],
    });
    const out = await service.transfers('f', 'u', {}, NOW);
    expect(out.outlets.map((o) => o.businessId)).toEqual(['b-and']);
    expect(bound(calls)).not.toContain('b-wh');
    const forged = await service.purchasing(
      'f',
      'u',
      { businessId: 'b-wh' },
      NOW,
    );
    expect(forged.outlets).toEqual([]);
    expect(bound(calls)).not.toContain('b-wh');
    // Area manager is MANAGER at its outlets: it may open their screens.
    expect(out.outlets[0].link).toEqual({ type: 'retail', slug: 'b-and' });
  });

  it('purchasing: console-only franchisees and uncovered outlets are never read', async () => {
    const { service, calls } = makeService();
    const out = await service.purchasing('f', 'u', {}, NOW);
    const ids = bound(calls);
    expect(ids).not.toContain('b-pune');
    expect(ids).not.toContain('b-unc');
    expect(out.outlets.map((o) => o.businessId)).toEqual(['b-and', 'b-wh']);
    expect(out.consoleOnly).toEqual([{ businessId: 'b-pune', name: 'Pune' }]);
    expect(out.notCovered).toEqual([
      { businessId: 'b-unc', name: 'Uncovered' },
    ]);
    // Each statement is filtered on the scope's ids.
    for (const c of calls) expect(c.text).toMatch(/business_id = ANY\(/);
    // UI-4a breakdowns ride on the same statements (no extra query), and the
    // outlet calendar (date + time zone) comes from the scope's own outlets.
    expect(calls.some((c) => /AS late_value/.test(c.text))).toBe(true);
    expect(calls.some((c) => /AS older_value/.test(c.text))).toBe(true);
    expect(calls.some((c) => /AS old_extra/.test(c.text))).toBe(true);
    expect(bound(calls)).not.toContain('b-pune');
    // A fixed number of statements: the 7 purchasing reads + the central POs.
    expect(calls).toHaveLength(8);
  });

  it('a viewer sees counts only and gets no outlet links', async () => {
    const { service } = makeService({ role: 'viewer' });
    const out = await service.purchasing('f', 'u', {}, NOW);
    // Viewers see money (plan §7 Q3) but have no access at outlets.
    expect(out.money).toBe(true);
    expect(out.outlets.every((o) => o.link === null)).toBe(true);
  });
});

describe('hqOutletRoles', () => {
  const outlets = [
    { businessId: 'co', relation: 'company', hqAccess: 'manager' },
    { businessId: 'fz', relation: 'franchisee', hqAccess: 'console' },
    { businessId: 'fm', relation: 'franchisee', hqAccess: 'manager' },
  ];
  const prismaWith = (
    rows: Array<{ businessId: string; role: string; status: string }>,
  ) =>
    ({
      business: {
        findMany: jest.fn(async () =>
          outlets.map((o) => ({
            id: o.businessId,
            type: 'retail',
            slug: o.businessId,
          })),
        ),
      },
      businessUser: { findMany: jest.fn(async () => rows) },
    }) as any;

  it('maps the brand role and lets a higher direct role win', async () => {
    const r = await hqOutletRoles(
      prismaWith([{ businessId: 'fz', role: 'accountant', status: 'active' }]),
      { userId: 'u', role: 'franchise_owner' },
      outlets,
    );
    expect(r.get('co')?.role).toBe('franchise_owner');
    expect(r.get('fz')?.role).toBe('accountant');
    expect(r.get('fm')?.role).toBe('manager');
  });

  it('a suspended direct row cuts off an area manager', async () => {
    const r = await hqOutletRoles(
      prismaWith([{ businessId: 'co', role: 'staff', status: 'suspended' }]),
      { userId: 'u', role: 'area_manager' },
      outlets,
    );
    expect(r.has('co')).toBe(false);
    expect(r.get('fm')?.role).toBe('manager');
  });
});
