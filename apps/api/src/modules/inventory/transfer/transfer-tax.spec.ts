import { Prisma } from '@prisma/client';
import {
  isGstRate,
  transferCreditLine,
  transferInvoiceLine,
  transferLineHeads,
  transferLineRate,
  transferTaxableValue,
  transferTaxTotals,
} from './transfer-tax';

const D = (v: string | number) => new Prisma.Decimal(v);

describe('transfer-tax (RX-11)', () => {
  it('values at WAC (the ledger value) or cost + 10 %, half-up to the paisa', () => {
    expect(transferTaxableValue('824.82', 'wac').toFixed(2)).toBe('824.82');
    expect(transferTaxableValue('824.82', 'cost_plus_10').toFixed(2)).toBe(
      '907.30',
    );
    // 0.05 × 1.1 = 0.055 → 0.06 (half-up)
    expect(transferTaxableValue('0.05', 'cost_plus_10').toFixed(2)).toBe(
      '0.06',
    );
  });

  it('IGST across states, CGST + SGST halves within one, each head rounded on its own', () => {
    expect(transferLineHeads(D('333.33'), 5, 'inter')).toEqual({
      cgst: D(0),
      sgst: D(0),
      igst: D('16.67'),
    });
    const intra = transferLineHeads(D('333.33'), 5, 'intra');
    // 333.33 × 2.5 % = 8.33325 → 8.33 each (the pair is 16.66, not 16.67)
    expect(intra.cgst.toFixed(2)).toBe('8.33');
    expect(intra.sgst.toFixed(2)).toBe('8.33');
    expect(intra.igst.toFixed(2)).toBe('0.00');
    expect(transferLineHeads(D('100'), 0, 'inter').igst.toFixed(2)).toBe(
      '0.00',
    );
  });

  it('totals are the sums of rounded lines, and the total = taxable + heads', () => {
    const lines = [
      transferInvoiceLine({
        valueSent: '333.33',
        ratePct: 5,
        valuation: 'wac',
        supply: 'intra',
      }),
      transferInvoiceLine({
        valueSent: '333.33',
        ratePct: 5,
        valuation: 'wac',
        supply: 'intra',
      }),
      transferInvoiceLine({
        valueSent: '1000',
        ratePct: 18,
        valuation: 'wac',
        supply: 'intra',
      }),
    ];
    const t = transferTaxTotals(lines);
    expect(t.taxable.toFixed(2)).toBe('1666.66');
    expect(t.cgst.toFixed(2)).toBe('106.66');
    expect(t.sgst.toFixed(2)).toBe('106.66');
    expect(t.total.toFixed(2)).toBe('1879.98');
    expect(t.total.eq(t.taxable.add(t.cgst).add(t.sgst).add(t.igst))).toBe(
      true,
    );
  });

  it('apparel slab on the per-piece taxable value: ₹2,500 a piece is 5 %, above it 18 %', () => {
    const rate = (taxable: number, qty = 2) =>
      transferLineRate({
        defaultTaxRate: 12,
        hsn: '62044200',
        quantity: D(qty),
        taxable: D(taxable),
        invoiceDate: '2026-10-26',
      });
    expect(rate(5000)).toBe(5);
    expect(rate(5000.02)).toBe(18);
    // cost + 10 % can push a piece over the line: decided on the invoice value.
    expect(rate(Number(transferTaxableValue('4600', 'cost_plus_10')))).toBe(18);
    // Not apparel: the item's own rate, else the default.
    expect(
      transferLineRate({
        customTaxRate: 18,
        defaultTaxRate: 5,
        hsn: '33049990',
        quantity: D(1),
        taxable: D(100),
        invoiceDate: '2026-10-26',
      }),
    ).toBe(18);
    // An explicit dispatch rate wins.
    expect(
      transferLineRate({
        explicitRate: 12,
        defaultTaxRate: 5,
        hsn: '62044200',
        quantity: D(1),
        taxable: D(100),
        invoiceDate: '2026-10-26',
      }),
    ).toBe(12);
    expect(isGstRate(7)).toBe(false);
    expect(isGstRate(0.25)).toBe(true);
  });

  it('the credit note gives back short pieces at the line value, never more than the line, head by head', () => {
    const line = {
      taxable: '1000.00',
      ratePct: 5,
      sentBase: '3',
      supply: 'inter' as const,
    };
    const one = transferCreditLine({ ...line, shortBase: '1' });
    expect(one.taxable.toFixed(2)).toBe('333.33');
    expect(one.igst.toFixed(2)).toBe('16.67');
    const all = transferCreditLine({ ...line, shortBase: '3' });
    expect(all.taxable.toFixed(2)).toBe('1000.00');
    expect(all.igst.toFixed(2)).toBe('50.00');
    expect(
      transferCreditLine({ ...line, shortBase: '0' }).taxable.toFixed(2),
    ).toBe('0.00');
    // Over 500 random lines the credit never exceeds its line.
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 500; i++) {
      const sent = 1 + Math.floor(rnd() * 40);
      const short = Math.floor(rnd() * (sent + 1));
      const taxable = (rnd() * 90000).toFixed(2);
      const rate = [5, 12, 18][i % 3];
      const supply = i % 2 ? 'intra' : 'inter';
      const inv = transferInvoiceLine({
        valueSent: taxable,
        ratePct: rate,
        valuation: 'wac',
        supply,
      });
      const cn = transferCreditLine({
        taxable: inv.taxable,
        ratePct: rate,
        sentBase: sent,
        shortBase: short,
        supply,
      });
      expect(cn.taxable.lte(inv.taxable)).toBe(true);
      expect(cn.cgst.lte(inv.cgst)).toBe(true);
      expect(cn.sgst.lte(inv.sgst)).toBe(true);
      expect(cn.igst.lte(inv.igst)).toBe(true);
    }
  });
});
