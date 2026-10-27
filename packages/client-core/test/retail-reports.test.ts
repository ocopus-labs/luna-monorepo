import { describe, expect, it } from 'vitest';
import { retailExportPath, retailKeys, retailQuery } from '../src';

describe('RX-46 retail report params', () => {
  it('keeps only the filters that are set, in a fixed order', () => {
    expect(
      retailQuery({ to: '2026-10-27', by: 'style', category: '', from: '2026-10-01', a: '70' }),
    ).toEqual({ from: '2026-10-01', to: '2026-10-27', by: 'style', a: '70' });
    expect(Object.keys(retailQuery({ b: '20', from: 'x', by: 'style' }))).toEqual([
      'from',
      'by',
      'b',
    ]);
  });

  it('keys a report by business, report and every filter', () => {
    const a = retailKeys.report('biz', 'abc', { from: 'f', to: 't', measure: 'margin' });
    const b = retailKeys.report('biz', 'abc', { measure: 'margin', to: 't', from: 'f' });
    expect(a).toEqual(b);
    expect(a.slice(0, 5)).toEqual(['biz', 'biz', 'analytics', 'retail', 'abc']);
    expect(retailKeys.report('biz', 'abc', { from: 'f' })).not.toEqual(a);
  });

  it('builds the same-origin CSV path with the report and filters', () => {
    expect(retailExportPath('b/1', 'sell-through', { from: '2026-10-01', to: '2026-10-27' })).toBe(
      '/api/v1/business/b%2F1/analytics/retail/export?report=sell-through&from=2026-10-01&to=2026-10-27',
    );
  });
});
