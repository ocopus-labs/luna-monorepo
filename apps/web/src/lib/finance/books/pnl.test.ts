import { describe, expect, it } from 'vitest';
import { hqKeys, pnlCompareFrom } from '@ocopus/client-core';
import { PNL_SECTION_ORDER, isCostSection, marginText, pnlChange } from './pnl';

describe('profit and loss display rules (RX-44)', () => {
  it('statement order: revenue, cost of sales, other income, expenses', () => {
    expect(PNL_SECTION_ORDER).toEqual(['revenue', 'cost_of_sales', 'other_income', 'expenses']);
    expect(isCostSection('cost_of_sales')).toBe(true);
    expect(isCostSection('expenses')).toBe(true);
    expect(isCostSection('revenue')).toBe(false);
  });

  it('a change is good when income rises and when a cost falls', () => {
    expect(pnlChange(1100, 1000)).toEqual({ text: '+10%', tone: 'success', direction: 'up' });
    expect(pnlChange(900, 1000)).toEqual({ text: '−10%', tone: 'destructive', direction: 'down' });
    expect(pnlChange(1100, 1000, true)).toMatchObject({ tone: 'destructive', direction: 'up' });
    expect(pnlChange(900, 1000, true)).toMatchObject({ tone: 'success', direction: 'down' });
    // A loss shrinking is an improvement: measured against the size of the base.
    expect(pnlChange(-50, -100)).toMatchObject({ text: '+50%', tone: 'success' });
  });

  it('no base: "0%" when both are zero, else new; no comparison: nothing', () => {
    expect(pnlChange(0, 0)).toEqual({ text: '0%', tone: 'neutral', direction: 'flat' });
    expect(pnlChange(10, 0)?.tone).toBe('neutral');
    expect(pnlChange(10, null)).toBeNull();
    expect(pnlChange('12.50', '10.00')?.text).toBe('+25%');
  });

  it('margins to one decimal, "—" without revenue', () => {
    expect(marginText(38.2)).toBe('38.2%');
    expect(marginText(null)).toBe('—');
  });

  it('the compare value from a URL, and HQ keys per range and comparison', () => {
    expect(pnlCompareFrom('previous')).toBe('previous');
    expect(pnlCompareFrom('last_year')).toBe('last_year');
    expect(pnlCompareFrom('yesterday')).toBeNull();
    expect(pnlCompareFrom(null)).toBeNull();
    expect(
      hqKeys.profitAndLoss('f1', { from: '2026-10-01', to: '2026-10-27', compare: null }),
    ).toEqual(['franchise', 'f1', 'hq', 'profit-and-loss', '2026-10-01', '2026-10-27', '']);
    // Under the brand's reports key, so an outlet joining or leaving refreshes it.
    expect(hqKeys.profitAndLoss('f1', {}).slice(0, 3)).toEqual(hqKeys.reports('f1'));
  });
});
