import { describe, expect, it } from 'vitest';
import type { DayCloseData } from '@ocopus/client-core';
import { drawerFacts, salesFacts, taxFacts, tenderFacts } from './day-close';

/** CQ-21 (R-19): the day close rows format server figures; nothing is added. */

const f = { currency: 'INR', timeZone: 'Asia/Kolkata' };

const day = {
  summary: {
    netSales: 2489,
    grossSales: 2589,
    refunds: 100,
    taxableValue: 2370.48,
    tax: 118.52,
    discounts: 0,
    serviceCharge: 0,
    bills: 4,
    creditNotes: 1,
    averageBill: 647.25,
    invoiceTax: 123.29,
    creditNoteTax: 4.77,
  },
  payments: {
    methods: [
      { key: 'cash', label: 'Cash', count: 2, gross: 1089, refunds: 100, net: 989 },
      { key: 'upi', label: 'UPI', count: 2, gross: 1500, refunds: 0, net: 1500 },
      { key: 'card', label: 'Card', count: 0, gross: 0, refunds: 0, net: 0 },
    ],
    netAmount: 2489,
    grossAmount: 2589,
    refundedAmount: 100,
  },
} as unknown as DayCloseData;

describe('day close facts', () => {
  it('sales: taxable value is labelled as before tax; no service charge row at 0', () => {
    const rows = salesFacts(day, f);
    expect(rows.map((r) => r.id)).toEqual(['gross', 'refunds', 'discounts', 'taxable', 'tax']);
    expect(rows.find((r) => r.id === 'taxable')).toMatchObject({
      value: '₹2,370.48',
      sub: 'Sales before tax, after refunds',
    });
  });

  it('tenders: only those used, then the server total (not a client sum)', () => {
    const rows = tenderFacts({ ...day, payments: { ...day.payments, netAmount: 1 } }, f);
    expect(rows.map((r) => r.id)).toEqual(['cash', 'upi', 'total']);
    expect(rows[0]).toMatchObject({ value: '₹989.00', sub: '2 payments · ₹100.00 refunded' });
    expect(rows[2]).toMatchObject({ label: 'Money taken', value: '₹1.00' });
  });

  it('drawers: each close with its stored difference, then the server Σ', () => {
    const rows = drawerFacts(
      {
        sessions: [
          {
            id: 'd1',
            openedAt: '2026-11-14T03:30:00.000Z',
            closedAt: '2026-11-14T16:30:00.000Z',
            closedBy: 'Asha',
            openingAmount: 500,
            expectedAmount: 1489,
            countedAmount: 1480,
            difference: -9,
          },
        ],
        difference: -9,
        stillOpen: 0,
      },
      f,
    );
    // 16:30 UTC is 22:00 on the business clock (Asia/Kolkata).
    expect(rows[0]!.label).toBe('Closed 22:00 by Asha');
    expect(rows[0]).toMatchObject({ value: '−₹9.00', tone: 'destructive' });
    expect(rows[0]!.sub).toBe('Expected ₹1,489.00 · counted ₹1,480.00');
    expect(rows[1]).toMatchObject({ id: 'total', value: '−₹9.00' });
    const even = drawerFacts({ sessions: [], difference: 0, stillOpen: 0 }, f);
    expect(even[0]).toMatchObject({ value: 'Balanced', tone: 'default' });
  });

  it('tax by rate: CGST and SGST, or IGST for an inter-state day', () => {
    const rows = taxFacts(
      [
        {
          rate: 5,
          invoiceCount: 4,
          taxableValue: 2465.71,
          cgst: 61.65,
          sgst: 61.64,
          igst: 0,
          otherTax: 0,
          totalTax: 123.29,
        },
        {
          rate: 18,
          invoiceCount: 1,
          taxableValue: 100,
          cgst: 0,
          sgst: 0,
          igst: 18,
          otherTax: 0,
          totalTax: 18,
        },
      ],
      f,
    );
    expect(rows[0]).toMatchObject({
      label: '5% GST',
      value: '₹123.29',
      sub: 'On ₹2,465.71 · CGST ₹61.65 · SGST ₹61.64',
    });
    expect(rows[1]!.sub).toBe('On ₹100.00 · IGST ₹18.00');
  });
});
