import { describe, expect, it } from 'vitest';
import {
  errorRowsCsv,
  failedImagesCsv,
  mappingFromTemplate,
  runImport,
  templateFromMapping,
  type ImportBatch,
} from '../src/imports/api';

const batch = (from: number, total: number, over: Partial<ImportBatch> = {}): ImportBatch => {
  const next = Math.min(from + 500, total);
  return {
    runId: 'r1',
    status: next >= total ? 'done' : 'paused',
    nextRow: next,
    totalRows: total,
    counts: { create: next - from, update: 0, skip: 0, error: 0 },
    runCounts: { create: next, update: 0, skip: 0, error: 0 },
    errors: [],
    totals: {},
    runTotals: {},
    notices: [],
    tookMs: 1,
    ...over,
  };
};

describe('RX-16 import helpers', () => {
  it('a saved mapping applies to a new file by header text', () => {
    const headers = ['Design No', 'Item Name', 'Sale Rate'];
    const saved = templateFromMapping({ styleCode: 0, name: 1, price: 2 }, headers);
    expect(saved).toEqual({ styleCode: 'Design No', name: 'Item Name', price: 'Sale Rate' });
    // The server stores normalised keys; the next file has another column order.
    expect(
      mappingFromTemplate(
        { styleCode: 'designno', name: 'itemname', price: 'salerate' },
        ['Sale Rate', 'ITEM NAME', 'design no.', 'Extra'],
      ),
    ).toEqual({ price: 0, name: 1, styleCode: 2 });
  });

  it('runs every batch with progress, from a resumed row', async () => {
    const calls: number[] = [];
    const seen: number[] = [];
    const out = await runImport(
      (from) => {
        calls.push(from);
        return Promise.resolve(batch(from, 1300));
      },
      { from: 500, runId: 'r1', onProgress: (p) => seen.push(p.nextRow) },
    );
    expect(calls).toEqual([500, 1000]);
    expect(seen).toEqual([1000, 1300]);
    expect(out.nextRow).toBe(1300);
  });

  it('continues from the server row after IMPORT_OUT_OF_STEP, once', async () => {
    const calls: number[] = [];
    let failed = false;
    const out = await runImport(
      (from) => {
        calls.push(from);
        if (from === 500 && !failed) {
          failed = true;
          return Promise.reject(Object.assign(new Error('409'), { nextRow: 1000 }));
        }
        return Promise.resolve(batch(from, 1200));
      },
      {
        onProgress: () => undefined,
        nextRowOf: (e) => (e as { nextRow?: number }).nextRow ?? null,
      },
    );
    expect(calls).toEqual([0, 500, 1000]);
    expect(out.nextRow).toBe(1200);
  });

  it('stops between batches when paused', async () => {
    const stop = new AbortController();
    const out = await runImport(
      (from) => {
        stop.abort();
        return Promise.resolve(batch(from, 2000));
      },
      { onProgress: () => undefined, signal: stop.signal },
    );
    expect(out.nextRow).toBe(500);
  });

  it('error rows and failed photos as CSV (quoted, BOM, CRLF)', () => {
    const csv = errorRowsCsv(
      ['Name', 'Price'],
      [{ line: 7, cells: ['Kurta, cotton', 'abc'], issues: [{ code: 'number_invalid', field: 'price' }] }],
      (i) => `${i.field} is not a number`,
      { row: 'Row', problem: 'What to fix' },
    );
    expect(csv).toBe('﻿Row,Name,Price,What to fix\r\n7,"Kurta, cotton",abc,price is not a number\r\n');
    const photos = failedImagesCsv(
      [{ line: 3, label: 'Tee', urls: ['http://a/x.png', 'http://b/y.png'], code: 'wrong_type' }],
      (c) => c,
      { row: 'Row', product: 'What', urls: 'Image URL', problem: 'Why' },
    );
    expect(photos).toContain('3,Tee,http://a/x.png | http://b/y.png,wrong_type');
  });
});
