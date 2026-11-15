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

describe('ML-5 brand import: a code taken by an outlet mid-batch (R3-3)', () => {
  const file = {
    buffer: Buffer.from(
      'Name,Category,SKU,Price\r\nStole,Acc,ST-1,499\r\nShawl,Acc,SH-1,899\r\n',
    ),
    originalname: 'brand.csv',
  };
  const mapping = JSON.stringify({ name: 0, category: 1, sku: 2, price: 3 });
  const conflict = (code: string) =>
    new ConflictException({ code, message: code });

  /** A brand write that refuses `refusals` times, then writes. */
  function world(refusals: Error[]) {
    // What outlets hold, read by each attempt: nothing, then ST-1 (raced in).
    const heldReads = [
      [],
      [{ code: 'st-1', outlet: 'Mehta Fashions', product: 'Silk stole' }],
    ];
    const tx = {
      $queryRaw: jest.fn(() => Promise.resolve(heldReads.shift() ?? [])),
    };
    const written: string[][] = [];
    const brand = {
      findBrandCatalog: jest.fn(() => Promise.resolve({ id: 'bc' })),
      writeBrandInExistingTx: jest.fn(
        (_t: unknown, _f: unknown, mutate: (d: unknown) => unknown) => {
          const draft = { categories: [], items: [], modifierGroups: [] };
          mutate(draft);
          const refusal = refusals.shift();
          if (refusal) return Promise.reject(refusal);
          written.push(draft.items.map((i: { name: string }) => i.name));
          return Promise.resolve({
            written: true,
            members: [{ businessId: 'a', revision: 3 }],
          });
        },
      ),
    };
    const prisma = {
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const events = { emit: jest.fn() };
    const svc = new BrandItemsImportService(
      prisma as never,
      brand as never,
      events as never,
    );
    return { svc, brand, events, written };
  }

  it('retries a code collision once: the raced style is a row naming the outlet and code, the rest is written', async () => {
    const t = world([conflict('CATALOG_ID_COLLISION')]);
    const out = await t.svc.applyBatch('f1', file, mapping, 0);
    expect(t.brand.writeBrandInExistingTx).toHaveBeenCalledTimes(2);
    expect(t.written).toEqual([['Shawl']]);
    expect(out).toMatchObject({
      done: true,
      counts: { create: 1, error: 1 },
      outletsUpdated: 1,
    });
    expect(out.errors).toMatchObject([
      {
        issues: [
          {
            code: 'outlet_item',
            params: { outlet: 'Mehta Fashions', code: 'st-1' },
          },
        ],
      },
    ]);
    expect(t.events.emit).toHaveBeenCalled();
  });

  it('a unique violation (CATALOG_CODE_TAKEN) is a code collision too', async () => {
    const t = world([conflict('CATALOG_CODE_TAKEN')]);
    const out = await t.svc.applyBatch('f1', file, mapping, 0);
    expect(out.counts).toMatchObject({ create: 1, error: 1 });
  });

  it('rethrows CATALOG_VERSION_CONFLICT (no retry, no row errors)', async () => {
    const t = world([conflict('CATALOG_VERSION_CONFLICT')]);
    const err = await t.svc
      .applyBatch('f1', file, mapping, 0)
      .catch((e: unknown) => e);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'CATALOG_VERSION_CONFLICT',
    });
    expect(t.brand.writeBrandInExistingTx).toHaveBeenCalledTimes(1);
    expect(t.events.emit).not.toHaveBeenCalled();
  });

  it('a second collision is thrown, never silently dropped', async () => {
    const t = world([
      conflict('CATALOG_ID_COLLISION'),
      conflict('CATALOG_ID_COLLISION'),
    ]);
    await expect(
      t.svc.applyBatch('f1', file, mapping, 0),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(t.events.emit).not.toHaveBeenCalled();
  });
});
