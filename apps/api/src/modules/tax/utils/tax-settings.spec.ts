jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { TaxService } from '../tax.service';
import { assignCreditNoteNumberInTx } from './credit-note-number';
import {
  assignInvoiceNumberInTx,
  previewInvoiceNumber,
} from './invoice-number';
import { resolveTaxSettings } from './tax-settings';

/**
 * The financial-year start an Indian business never chose is April (India's
 * FY runs April–March), January elsewhere; a stored month always wins. Every
 * reader (settings, invoice numbers, credit notes, the save) agrees, and a
 * business moving from January to April gets a fresh `2026-27` series while
 * its `2026` numbers stay as issued.
 */

const INDIA = { currency: 'INR', address: { country: 'in' } };
const UK = { currency: 'GBP', address: { country: 'uk' } };

describe('resolveTaxSettings', () => {
  it('April for an Indian business with no stored month', () => {
    expect(
      resolveTaxSettings({ ...INDIA, settings: {} }).financialYearStart,
    ).toBe(4);
    // Country decides; then INR; then the GST regime.
    expect(
      resolveTaxSettings({
        currency: 'USD',
        address: { country: 'IN' },
        settings: {},
      }).financialYearStart,
    ).toBe(4);
    expect(
      resolveTaxSettings({ currency: 'INR', address: {}, settings: {} })
        .financialYearStart,
    ).toBe(4);
    expect(
      resolveTaxSettings({
        currency: null,
        address: {},
        settings: { tax: { regime: 'gst_india' } },
      }).financialYearStart,
    ).toBe(4);
    // The settings-blob currency counts when the column is empty.
    expect(
      resolveTaxSettings({
        currency: null,
        address: null,
        settings: { currency: 'INR' },
      }).financialYearStart,
    ).toBe(4);
  });

  it('January elsewhere, as today', () => {
    expect(resolveTaxSettings({ ...UK, settings: {} }).financialYearStart).toBe(
      1,
    );
    expect(
      resolveTaxSettings({
        currency: 'INR',
        address: { country: 'us' },
        settings: {},
      }).financialYearStart,
    ).toBe(1);
    expect(resolveTaxSettings(null).financialYearStart).toBe(1);
  });

  it('a stored month wins, January included', () => {
    expect(
      resolveTaxSettings({
        ...INDIA,
        settings: { tax: { financialYearStart: 1 } },
      }).financialYearStart,
    ).toBe(1);
    expect(
      resolveTaxSettings({
        ...UK,
        settings: { tax: { financialYearStart: 4 } },
      }).financialYearStart,
    ).toBe(4);
    // Junk is not a choice.
    expect(
      resolveTaxSettings({
        ...INDIA,
        settings: { tax: { financialYearStart: '1' } },
      }).financialYearStart,
    ).toBe(4);
  });

  it('keeps the other defaults and stored values', () => {
    const t = resolveTaxSettings({
      ...INDIA,
      settings: { tax: { enabled: true, invoicePrefix: 'AB' } },
    });
    expect(t).toMatchObject({
      enabled: true,
      invoicePrefix: 'AB',
      regime: 'custom',
    });
  });
});

function numberingTx(row: Record<string, unknown>) {
  const counters = new Map<string, number>();
  const noteCounters = new Map<string, number>();
  const tx = {
    counters,
    noteCounters,
    row,
    restaurant: { findUnique: jest.fn(() => Promise.resolve(tx.row)) },
    invoiceCounter: {
      upsert: jest.fn(({ where }: any) => {
        const key = where.restaurantId_financialYear.financialYear as string;
        const next = (counters.get(key) ?? 0) + 1;
        counters.set(key, next);
        return Promise.resolve({ lastNumber: next });
      }),
      findUnique: jest.fn(({ where }: any) => {
        const n = counters.get(where.restaurantId_financialYear.financialYear);
        return Promise.resolve(n === undefined ? null : { lastNumber: n });
      }),
    },
    $queryRawUnsafe: jest.fn(
      (_sql: string, _id: string, fy: string, kind: string) => {
        const key = `${fy}:${kind}`;
        const next = (noteCounters.get(key) ?? 0) + 1;
        noteCounters.set(key, next);
        return Promise.resolve([{ last_number: next }]);
      },
    ),
  };
  return tx;
}

describe('invoice and credit-note numbers follow the resolved FY start', () => {
  afterEach(() => jest.useRealTimers());

  it('an Indian business with no stored month numbers on 2026-27', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-12T06:00:00Z') });
    const tx = numberingTx({
      ...INDIA,
      timezone: 'Asia/Kolkata',
      settings: { tax: { enabled: true, invoicePrefix: 'INV' } },
    });
    await expect(assignInvoiceNumberInTx(tx as any, 'r-1')).resolves.toBe(
      'INV/2026-27/0001',
    );
    await expect(previewInvoiceNumber(tx as any, 'r-1')).resolves.toMatchObject(
      {
        financialYear: '2026-27',
        nextInvoiceNumber: 'INV/2026-27/0002',
      },
    );
    const note = await assignCreditNoteNumberInTx(tx as any, 'r-1', {
      invoiceNumber: 'INV/2026-27/0001',
      creditNoteAmount: 10,
      at: new Date('2026-10-12T06:00:00Z'),
    } as any);
    expect(note).toEqual({
      number: 'INV2627/C000001',
      financialYear: '2026-27',
    });
  });

  it('a UK business with no stored month keeps the calendar year', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-12T06:00:00Z') });
    const tx = numberingTx({
      ...UK,
      timezone: 'Europe/London',
      settings: { tax: { enabled: true, invoicePrefix: 'INV' } },
    });
    await expect(assignInvoiceNumberInTx(tx as any, 'r-1')).resolves.toBe(
      'INV/2026/0001',
    );
  });

  it('switching January → April mid-year starts a new series and never reuses a 2026 number', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-12T06:00:00Z') });
    const tx = numberingTx({
      ...INDIA,
      timezone: 'Asia/Kolkata',
      settings: {
        tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 1 },
      },
    });
    const before: string[] = [];
    for (let i = 0; i < 42; i++)
      before.push((await assignInvoiceNumberInTx(tx as any, 'r-1'))!);
    expect(before[0]).toBe('INV/2026/0001');
    expect(before[41]).toBe('INV/2026/0042');

    // The backfill (or the owner) sets April.
    tx.row = {
      ...tx.row,
      settings: {
        tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 4 },
      },
    };
    const after: string[] = [];
    for (let i = 0; i < 42; i++)
      after.push((await assignInvoiceNumberInTx(tx as any, 'r-1'))!);
    expect(after[0]).toBe('INV/2026-27/0001');
    expect(after.filter((n) => before.includes(n))).toEqual([]);
    // The calendar counter is left exactly where it was.
    expect(tx.counters.get('2026')).toBe(42);
    expect(tx.counters.get('2026-27')).toBe(42);

    // Switching back resumes the calendar counter, which only counts up.
    tx.row = {
      ...tx.row,
      settings: {
        tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 1 },
      },
    };
    await expect(assignInvoiceNumberInTx(tx as any, 'r-1')).resolves.toBe(
      'INV/2026/0043',
    );
  });
});

describe('TaxService reads and saves the resolved FY start', () => {
  const makeService = (row: Record<string, unknown>) => {
    const tx = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      restaurant: {
        findUnique: jest.fn().mockResolvedValue(row),
        update: jest.fn().mockResolvedValue({}),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      restaurant: { findUnique: jest.fn().mockResolvedValue(row) },
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    return { service: new TaxService(prisma as any), tx };
  };
  const savedTax = (tx: { restaurant: { update: jest.Mock } }) =>
    (tx.restaurant.update.mock.calls[0][0] as any).data.settings.tax;

  it('GET shows April for an Indian business that never chose', async () => {
    const { service } = makeService({ ...INDIA, settings: {} });
    await expect(service.getSettings('r-1')).resolves.toMatchObject({
      financialYearStart: 4,
    });
  });

  it('a save without the month (switching tax off) stores April, not January', async () => {
    const { service, tx } = makeService({ ...INDIA, settings: {} });
    await service.updateSettings('r-1', { enabled: false }, 'u-1');
    expect(savedTax(tx).financialYearStart).toBe(4);
  });

  it('a save without the month keeps a stored January', async () => {
    const { service, tx } = makeService({
      ...INDIA,
      settings: { tax: { financialYearStart: 1 } },
    });
    await service.updateSettings('r-1', { enabled: false }, 'u-1');
    expect(savedTax(tx).financialYearStart).toBe(1);
  });

  it('an explicit month is stored as sent', async () => {
    const { service, tx } = makeService({ ...INDIA, settings: {} });
    await service.updateSettings('r-1', { financialYearStart: 7 }, 'u-1');
    expect(savedTax(tx).financialYearStart).toBe(7);
  });

  it('choosing GST on a business with no other Indian signal gives April', async () => {
    const { service, tx } = makeService({
      currency: null,
      address: {},
      settings: {},
    });
    await service.updateSettings('r-1', { regime: 'gst_india' }, 'u-1');
    expect(savedTax(tx).financialYearStart).toBe(4);
  });

  it('elsewhere a save without the month keeps January', async () => {
    const { service, tx } = makeService({ ...UK, settings: {} });
    await service.updateSettings('r-1', { enabled: false }, 'u-1');
    expect(savedTax(tx).financialYearStart).toBe(1);
  });
});
