import { ConflictException } from '@nestjs/common';
import {
  BrandItemsImportService,
  splitHeld,
  type HeldCode,
} from './brand-items.import';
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

describe('ML-5 brand import: a code taken by an outlet mid-batch (R2-5)', () => {
  it('turns the refused brand write into rows to fix and moves on', async () => {
    const prisma = {
      $transaction: jest.fn(() =>
        Promise.reject(
          new ConflictException({
            code: 'CATALOG_ID_COLLISION',
            message: 'taken',
          }),
        ),
      ),
    };
    const events = { emit: jest.fn() };
    const svc = new BrandItemsImportService(
      prisma as never,
      {} as never,
      events as never,
    );
    const file = {
      buffer: Buffer.from(
        'Name,Category,SKU,Price\r\nStole,Acc,ST-1,499\r\nShawl,Acc,SH-1,899\r\n',
      ),
      originalname: 'brand.csv',
    };
    const out = await svc.applyBatch(
      'f1',
      file,
      JSON.stringify({ name: 0, category: 1, sku: 2, price: 3 }),
      0,
    );
    expect(out).toMatchObject({
      done: true,
      nextRow: 2,
      counts: { create: 0, error: 2 },
      outletsUpdated: 0,
    });
    expect(out.errors.map((e) => e.issues[0].code)).toEqual([
      'code_conflict',
      'code_conflict',
    ]);
    expect(events.emit).not.toHaveBeenCalled();
  });
});
