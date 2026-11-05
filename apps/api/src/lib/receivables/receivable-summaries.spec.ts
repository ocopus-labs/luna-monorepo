jest.mock('./receivable-reads', () => {
  const { Prisma } =
    jest.requireActual<typeof import('@prisma/client')>('@prisma/client');
  return {
    loadReceivableInvoices: jest.fn(),
    loadReceiptTotals: jest.fn(),
    NO_RECEIPTS: {
      received: new Prisma.Decimal(0),
      advances: new Prisma.Decimal(0),
    },
  };
});

import { Prisma } from '@prisma/client';
import { loadReceiptTotals, loadReceivableInvoices } from './receivable-reads';
import { loadReceivableSummaries } from './receivable-summaries';

/**
 * RX-69: a reminder quotes the same figures Finance › Receivables shows.
 * `loadReceivableSummaries` runs the same reads with the business, zone and
 * currency it was given, and the same arithmetic (`receivableSummary`).
 */

const D = (v: string) => new Prisma.Decimal(v);
const invoices = jest.mocked(loadReceivableInvoices);
const receipts = jest.mocked(loadReceiptTotals);

const inv = (dueDate: string, charged: string) => ({
  orderId: `o-${dueDate}`,
  label: 'INV',
  docDate: '2026-09-01',
  dueDate,
  charged: D(charged),
  refunded: D('0'),
  allocated: D('0'),
});

beforeEach(() => {
  invoices.mockReset();
  receipts.mockReset();
});

describe('loadReceivableSummaries', () => {
  it('passes the business, ids, zone and currency through to both reads', async () => {
    invoices.mockResolvedValue(new Map());
    receipts.mockResolvedValue(new Map());
    const db = {} as never;
    await loadReceivableSummaries(db, {
      businessId: 'b-1',
      customerIds: ['c-1'],
      timeZone: 'Asia/Kolkata',
      currency: 'INR',
      today: '2026-11-05',
    });
    expect(invoices).toHaveBeenCalledWith(
      db,
      'b-1',
      ['c-1'],
      'Asia/Kolkata',
      'INR',
    );
    expect(receipts).toHaveBeenCalledWith(db, 'b-1', ['c-1'], 'INR');
  });

  it('balance = charged − received to the paisa; overdue only past the due date', async () => {
    invoices.mockResolvedValue(
      new Map([
        ['c-1', [inv('2026-10-01', '1000.25'), inv('2026-11-30', '500.25')]],
      ]),
    );
    receipts.mockResolvedValue(
      new Map([['c-1', { received: D('250'), advances: D('0') }]]),
    );
    const m = await loadReceivableSummaries({} as never, {
      businessId: 'b-1',
      customerIds: ['c-1'],
      timeZone: 'Asia/Kolkata',
      currency: 'INR',
      today: '2026-11-05',
    });
    const s = m.get('c-1');
    expect(s.balance.toFixed(2)).toBe('1250.50');
    expect(s.overdue.toFixed(2)).toBe('1000.25');
    expect(s.oldestDue).toBe('2026-10-01');
  });

  it('a listed id with nothing on account gets an all-zero summary', async () => {
    invoices.mockResolvedValue(new Map());
    receipts.mockResolvedValue(new Map());
    const m = await loadReceivableSummaries({} as never, {
      businessId: 'b-1',
      customerIds: ['c-9'],
      timeZone: 'Asia/Kolkata',
      currency: 'INR',
      today: '2026-11-05',
    });
    expect(m.get('c-9').balance.toFixed(2)).toBe('0.00');
    expect(m.get('c-9').oldestDue).toBeNull();
  });

  it('null ids = everyone with a bill or a receipt (union, no duplicates)', async () => {
    invoices.mockResolvedValue(
      new Map([
        ['a', [inv('2026-10-01', '10')]],
        ['b', []],
      ]),
    );
    receipts.mockResolvedValue(
      new Map([
        ['b', { received: D('1'), advances: D('0') }],
        ['c', { received: D('5'), advances: D('5') }],
      ]),
    );
    const m = await loadReceivableSummaries({} as never, {
      businessId: 'b-1',
      customerIds: null,
      timeZone: 'Asia/Kolkata',
      currency: 'INR',
      today: '2026-11-05',
    });
    expect([...m.keys()].sort()).toEqual(['a', 'b', 'c']);
    expect(m.get('c').balance.toFixed(2)).toBe('-5.00');
  });
});
