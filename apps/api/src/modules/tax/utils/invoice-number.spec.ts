import 'reflect-metadata';
import { validate } from 'class-validator';
import { INVOICE_PREFIX_PATTERN } from '@ocopus/domain';
import { plainToInstance } from 'class-transformer';
import { UpdateTaxSettingsDto } from '../dto/update-tax-settings.dto';
import {
  assignInvoiceNumberInTx,
  financialYearFor,
  formatInvoiceNumber,
} from './invoice-number';

/**
 * OFF-00 (CGST Rule 46(b)): every invoice number the API mints is at most 16
 * characters of letters, digits, `-` and `/`, and unique within the FY. The
 * exhaustive property tests live with the formatter in
 * `packages/domain/test/invoice-number.test.ts`; these pin the API's use of
 * it: the counter, the business time zone and the transition rule.
 */

const RULE_46 = /^[A-Za-z0-9/-]{1,16}$/;

function makeTx(tax: Record<string, unknown>, timezone = 'Asia/Kolkata') {
  const counters = new Map<string, number>();
  return {
    counters,
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        settings: { tax: { enabled: true, ...tax } },
        timezone,
      }),
    },
    invoiceCounter: {
      upsert: jest.fn(({ where }: any) => {
        const key = where.restaurantId_financialYear.financialYear as string;
        const next = (counters.get(key) ?? 0) + 1;
        counters.set(key, next);
        return Promise.resolve({ lastNumber: next });
      }),
    },
  };
}

describe('assignInvoiceNumberInTx (OFF-00, D9: compact from launch)', () => {
  afterEach(() => jest.useRealTimers());

  it('FY 2026-27 is compact from the first invoice (D9)', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-12T06:00:00Z') });
    const tx = makeTx({ invoicePrefix: 'INV', financialYearStart: 4 });
    await expect(assignInvoiceNumberInTx(tx as any, 'r-1')).resolves.toBe(
      'INV2627/000001',
    );
  });

  it('the 10,000th invoice continues the same counter and shape', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-12T06:00:00Z') });
    const tx = makeTx({ invoicePrefix: 'INV', financialYearStart: 4 });
    tx.counters.set('2026-27', 9998);
    const a = await assignInvoiceNumberInTx(tx as any, 'r-1');
    const b = await assignInvoiceNumberInTx(tx as any, 'r-1');
    expect([a, b]).toEqual(['INV2627/009999', 'INV2627/010000']);
    expect(tx.counters.get('2026-27')).toBe(10000);
  });

  it('a stored prefix longer than 4 is derived, setting untouched', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-12T06:00:00Z') });
    const tx = makeTx({
      invoicePrefix: 'RESTO-KOLKATA-2026',
      financialYearStart: 4,
    });
    const n = await assignInvoiceNumberInTx(tx as any, 'r-1');
    expect(n).toBe('REST2627/000001');
    expect(n!.length).toBeLessThanOrEqual(16);
  });

  it('1 April 2027 00:00 in the business zone starts FY 2027-28', async () => {
    // 18:30 UTC on 31 March is midnight IST.
    jest.useFakeTimers({ now: new Date('2027-03-31T18:30:00Z') });
    const ist = makeTx({ invoicePrefix: 'INV', financialYearStart: 4 });
    await expect(assignInvoiceNumberInTx(ist as any, 'r-1')).resolves.toBe(
      'INV2728/000001',
    );
    const utc = makeTx({ invoicePrefix: 'INV', financialYearStart: 4 }, 'UTC');
    await expect(assignInvoiceNumberInTx(utc as any, 'r-1')).resolves.toBe(
      'INV2627/000001',
    );
  });

  it('OFF-05a: an offline sale is numbered in the series of the FY it is issued (synced) in, in business time', async () => {
    // Captured 23:30 IST on 31 March 2027 (the capture never reaches the
    // allocator: the invoice is issued at sync, Rule 46(b)).
    const tx = makeTx({ invoicePrefix: 'INV', financialYearStart: 4 });
    tx.counters.set('2026-27', 41);
    // Synced 23:55 IST on 31 March: still FY 2026-27.
    jest.useFakeTimers({ now: new Date('2027-03-31T18:25:00Z') });
    await expect(assignInvoiceNumberInTx(tx as any, 'r-1')).resolves.toBe(
      'INV2627/000042',
    );
    // Synced 00:10 IST on 1 April (UTC still says 31 March): FY 2027-28's
    // own series, from 1; the old year's counter is untouched.
    jest.setSystemTime(new Date('2027-03-31T18:40:00Z'));
    await expect(assignInvoiceNumberInTx(tx as any, 'r-1')).resolves.toBe(
      'INV2728/000001',
    );
    expect(tx.counters.get('2026-27')).toBe(42);
    expect(tx.counters.get('2027-28')).toBe(1);
  });

  it('returns null and burns nothing when tax is off', async () => {
    const tx = makeTx({ enabled: false });
    await expect(assignInvoiceNumberInTx(tx as any, 'r-1')).resolves.toBeNull();
    expect(tx.invoiceCounter.upsert).not.toHaveBeenCalled();
  });

  it('every number is compliant and unique', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-12T06:00:00Z') });
    const tx = makeTx({ invoicePrefix: 'AB', financialYearStart: 4 });
    tx.counters.set('2026-27', 99_990);
    const seen = new Set<string>();
    for (let i = 0; i < 30; i++) {
      const n = (await assignInvoiceNumberInTx(tx as any, 'r-1'))!;
      expect(n).toMatch(RULE_46);
      expect(seen.has(n)).toBe(false);
      seen.add(n);
    }
    expect([...seen].every((n) => n.startsWith('AB2627/'))).toBe(true);
  });
});

describe('formatInvoiceNumber / financialYearFor', () => {
  it('is compact for every FY label (D9)', () => {
    expect(formatInvoiceNumber('INV', '2026-27', 1)).toBe('INV2627/000001');
    expect(formatInvoiceNumber('INV', '2027-28', 1)).toBe('INV2728/000001');
    expect(formatInvoiceNumber('INV', '2026', 1)).toBe('INV2026/000001');
    expect(formatInvoiceNumber('INV', '2028', 1)).toBe('INV2028/000001');
  });

  it('keeps its labels', () => {
    const at = new Date('2026-10-12T06:00:00Z');
    expect(financialYearFor(4, at, 'Asia/Kolkata')).toBe('2026-27');
    expect(financialYearFor(1, at, 'Asia/Kolkata')).toBe('2026');
  });
});

describe('UpdateTaxSettingsDto.invoicePrefix', () => {
  const errorsFor = async (invoicePrefix: unknown) =>
    validate(plainToInstance(UpdateTaxSettingsDto, { invoicePrefix }));

  it('accepts 1–4 letters or digits', async () => {
    for (const ok of ['A', 'INV', 'ab12', '2026']) {
      expect(await errorsFor(ok)).toHaveLength(0);
    }
  });

  it('agrees with the shared rule for every short candidate', async () => {
    const next = (i: number) => 'Ab90-/ é'[i % 8];
    for (let len = 0; len <= 6; len++) {
      for (let k = 0; k < 8; k++) {
        const value = Array.from({ length: len }, (_, i) => next(i + k)).join(
          '',
        );
        const ok = (await errorsFor(value)).length === 0;
        expect(ok).toBe(INVOICE_PREFIX_PATTERN.test(value));
      }
    }
  });

  it('refuses anything that could push a number past 16 characters', async () => {
    for (const bad of [
      '',
      'INVOI',
      'IN-V',
      'IN/V',
      'IN V',
      '0INV',
      'A'.repeat(20),
    ]) {
      expect((await errorsFor(bad)).length).toBeGreaterThan(0);
    }
  });
});
