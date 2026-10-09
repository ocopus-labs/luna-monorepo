import { describe, expect, it } from 'vitest';
import {
  accountingDownloadPath,
  classifyFiling,
  filingPeriod,
  financialYearLabel,
  financialYearStart,
  monthName,
  quarterStart,
  shiftMonth,
  taxReturnExportPath,
} from '../src/finance/tax';

/** Filing periods for GST and exports (finance-brief §5.4, §5.5, D14). */
describe('filing periods', () => {
  it('quarters follow an April financial year', () => {
    expect(quarterStart('2026-10-09', 4)).toBe('2026-10-01');
    expect(quarterStart('2026-06-30', 4)).toBe('2026-04-01');
    expect(quarterStart('2027-02-14', 4)).toBe('2027-01-01');
    // Calendar quarters with a January year.
    expect(quarterStart('2026-11-05', 1)).toBe('2026-10-01');
  });

  it('the financial year starts in its start month, before or after New Year', () => {
    expect(financialYearStart('2026-10-09', 4)).toBe('2026-04-01');
    expect(financialYearStart('2027-03-31', 4)).toBe('2026-04-01');
    expect(financialYearStart('2027-04-01', 4)).toBe('2027-04-01');
    expect(financialYearLabel('2026-10-09', 4)).toBe('FY 2026–27');
    expect(financialYearLabel('2026-10-09', 1)).toBe('FY 2026');
  });

  it('presets are whole periods, never past today', () => {
    const today = '2026-10-09';
    expect(filingPeriod('last_month', today, 4)).toMatchObject({
      from: '2026-09-01',
      to: '2026-09-30',
    });
    expect(filingPeriod('this_month', today, 4)).toMatchObject({
      from: '2026-10-01',
      to: '2026-10-09',
    });
    expect(filingPeriod('this_quarter', today, 4)).toMatchObject({
      from: '2026-10-01',
      to: '2026-10-09',
    });
    expect(filingPeriod('last_quarter', today, 4)).toMatchObject({
      from: '2026-07-01',
      to: '2026-09-30',
    });
    expect(filingPeriod('this_fy', today, 4)).toMatchObject({
      from: '2026-04-01',
      to: '2026-10-09',
    });
    expect(classifyFiling('2026-07-01', '2026-09-30', today, 4)).toBe('last_quarter');
    expect(classifyFiling('2026-07-02', '2026-09-30', today, 4)).toBeNull();
  });

  it('months in words and steps', () => {
    expect(monthName('2026-10')).toBe('October 2026');
    expect(monthName('2026-10', false)).toBe('October');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
  });

  it('download paths are encoded and same-origin', () => {
    expect(taxReturnExportPath('b 1', '2026-10-01', '2026-10-31')).toBe(
      '/api/v1/business/b%201/tax/export?from=2026-10-01&to=2026-10-31&format=csv',
    );
    expect(accountingDownloadPath('b1', 'x/1')).toBe(
      '/api/v1/business/b1/accounting/exports/x%2F1/download',
    );
  });
});
