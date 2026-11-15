import { splitHeld, type HeldCode } from './brand-items.import';
import type { ImportRecord } from './import-records';

const row = (line: number, v: Record<string, string | null>): ImportRecord => ({
  line,
  v,
  sides: {},
  issues: [],
});

describe('ML-5 brand import: codes an outlet already sells', () => {
  const held = new Map<string, HeldCode>([
    [
      'mffk01-m',
      { code: 'mffk01-m', outlet: 'Mehta Fashions', product: 'Cotton kurta' },
    ],
  ]);

  it('refuses every row of a style one of whose codes an outlet holds, and keeps the rest', () => {
    const records = [
      row(2, {
        styleCode: 'MFFK01',
        name: 'Cotton kurta',
        size: 'M',
        sku: 'MFFK01-M',
      }),
      row(3, {
        styleCode: 'mffk 01',
        name: 'Cotton kurta',
        size: 'L',
        sku: 'MFFK01-L',
      }),
      row(4, { styleCode: 'AK02', name: 'Anarkali', size: 'S', sku: 'AK02-S' }),
      row(5, { name: 'Dupatta', barcode: ' MFFK01-M ' }),
    ];
    const out = splitHeld(records, held);
    expect(out.rows.map((r) => r.line)).toEqual([4]);
    expect(out.refused.map((r) => r.line)).toEqual([2, 3, 5]);
    expect(out.refused[0]).toMatchObject({
      action: 'error',
      label: 'Cotton kurta',
      issues: [
        {
          code: 'outlet_item',
          field: 'sku',
          params: { outlet: 'Mehta Fashions', product: 'Cotton kurta' },
        },
      ],
    });
  });

  it('passes everything through when no outlet holds a code', () => {
    const records = [row(2, { name: 'Kurta', sku: 'NEW-1' })];
    expect(splitHeld(records, new Map())).toEqual({
      rows: records,
      refused: [],
    });
  });
});
