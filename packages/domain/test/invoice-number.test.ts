import { describe, expect, it } from 'vitest';
import {
  compactFinancialYear,
  compactFormatRequired,
  compactInvoiceNumber,
  compactInvoicePrefix,
  financialYearAt,
  financialYearLabel,
  invoiceNumberFor,
  invoicePrefixNeedsChange,
  isCompliantInvoiceNumber,
  isValidInvoicePrefix,
  legacyInvoiceNumber,
  type GstDocumentSeries,
} from '../src';

/** Rule 46(b), restated independently of the module under test. */
const RULE_46 = /^[A-Za-z0-9/-]{1,16}$/;
/** The e-invoice `DocDtls.No` first character: a letter or 1–9. */
const IRP_FIRST = /^[A-Za-z1-9]/;

/** Small seeded PRNG (mulberry32) so the generated cases are reproducible. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Everything an old `invoicePrefix` (MaxLength 20, no charset check) could hold.
const PREFIX_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/- #_.&@é';

function randomPrefix(next: () => number): string {
  const length = Math.floor(next() * 21); // 0..20
  let s = '';
  for (let i = 0; i < length; i++) s += PREFIX_CHARS[Math.floor(next() * PREFIX_CHARS.length)];
  return s;
}

/** The cut-over OFF-00 first proposed, kept to test the legacy path (D9 now: none). */
const APRIL_2027 = { year: 2027, month: 4 } as const;

/** Digit-count boundaries up to 999 999, plus the 7-digit headroom. */
const BOUNDARY_SEQS = [1, 9, 10, 99, 100, 999, 1000, 9999, 10000, 99999, 100000, 999999];

const FYS: Array<{ fy: string; start: number }> = [
  { fy: '2026-27', start: 4 }, // transition year (legacy where it fits)
  { fy: '2027-28', start: 4 }, // compact
  { fy: '2026', start: 1 }, // calendar year, before the cut
  { fy: '2028', start: 1 }, // calendar year, after the cut
  { fy: '2099-00', start: 7 },
];

describe('financial year (business time zone)', () => {
  it('labels April and January starts', () => {
    expect(financialYearLabel(4, 2026, 10)).toBe('2026-27');
    expect(financialYearLabel(4, 2027, 3)).toBe('2026-27');
    expect(financialYearLabel(4, 2027, 4)).toBe('2027-28');
    expect(financialYearLabel(1, 2026, 10)).toBe('2026');
    expect(financialYearLabel(4, 2099, 5)).toBe('2099-00');
  });

  it('1 April 00:00 IST is already the new year while UTC says 31 March', () => {
    const at = new Date('2027-03-31T18:30:00Z'); // 2027-04-01 00:00 IST
    expect(financialYearAt(4, at, 'Asia/Kolkata')).toBe('2027-28');
    expect(financialYearAt(4, at, 'UTC')).toBe('2026-27');
    expect(financialYearAt(4, new Date('2027-03-31T18:29:59Z'), 'Asia/Kolkata')).toBe('2026-27');
  });

  it('compacts the label to 4 digits', () => {
    expect(compactFinancialYear('2026-27')).toBe('2627');
    expect(compactFinancialYear('2099-00')).toBe('9900');
    expect(compactFinancialYear('2026')).toBe('2026');
    expect(() => compactFinancialYear('26-27')).toThrow(RangeError);
  });

  it('D9: compact for every FY by default (compact from launch)', () => {
    for (const { fy, start } of [
      { fy: '2025-26', start: 4 },
      { fy: '2026-27', start: 4 },
      { fy: '2026', start: 1 },
      { fy: '2027-28', start: 4 },
    ]) {
      expect(compactFormatRequired(fy, start)).toBe(true);
    }
    expect(invoiceNumberFor({ prefix: 'INV', financialYear: '2026-27', financialYearStart: 4, sequence: 1 })).toEqual({
      number: 'INV2627/000001',
      format: 'compact',
    });
  });

  it('with a cut-over, compact is required from FYs starting on or after it', () => {
    expect(compactFormatRequired('2026-27', 4, APRIL_2027)).toBe(false);
    expect(compactFormatRequired('2027-28', 4, APRIL_2027)).toBe(true);
    expect(compactFormatRequired('2026-27', 7, APRIL_2027)).toBe(false);
    expect(compactFormatRequired('2027-28', 2, APRIL_2027)).toBe(false); // starts Feb 2027
    expect(compactFormatRequired('2027-28', 5, APRIL_2027)).toBe(true);
    expect(compactFormatRequired('2027', 1, APRIL_2027)).toBe(false); // Jan–Dec 2027
    expect(compactFormatRequired('2028', 1, APRIL_2027)).toBe(true);
  });
});

describe('prefix', () => {
  it('a new prefix is 1–4 letters or digits', () => {
    for (const ok of ['A', 'INV', 'inv1', 'AB12', '2026', 'A0']) expect(isValidInvoicePrefix(ok)).toBe(true);
    for (const bad of ['', 'INVOI', 'IN-V', 'IN/V', 'IN V', 'INVÉ', '0INV', '0'])
      expect(isValidInvoicePrefix(bad)).toBe(false);
  });

  it('an older prefix derives deterministically to its first 4 letters/digits', () => {
    expect(compactInvoicePrefix('INV')).toBe('INV');
    expect(compactInvoicePrefix('INV-KOL')).toBe('INVK');
    expect(compactInvoicePrefix('RESTO/2026')).toBe('REST');
    expect(compactInvoicePrefix('a b')).toBe('ab');
    expect(compactInvoicePrefix('--//')).toBe('INV');
    expect(compactInvoicePrefix('0-INV')).toBe('INV');
    expect(compactInvoicePrefix('000')).toBe('INV');
    expect(compactInvoicePrefix('')).toBe('INV');
    expect(compactInvoicePrefix(null)).toBe('INV');
    expect(invoicePrefixNeedsChange('INV-KOL')).toBe(true);
    expect(invoicePrefixNeedsChange('INV')).toBe(false);
    expect(invoicePrefixNeedsChange('')).toBe(false);
  });
});

describe('compact format', () => {
  it('matches the brief', () => {
    expect(compactInvoiceNumber('INV', '2026-27', 123)).toBe('INV2627/000123');
    expect(compactInvoiceNumber('ABCD', '2027-28', 999999)).toBe('ABCD2728/999999');
    expect(compactInvoiceNumber('INV', '2026-27', 12, 'credit_note')).toBe('INV2627/C000012');
    expect(compactInvoiceNumber('INV', '2026-27', 12, 'debit_note')).toBe('INV2627/D000012');
    // 7-digit headroom while it still fits 16.
    expect(compactInvoiceNumber('ABCD', '2027-28', 9999999)).toBe('ABCD2728/9999999');
    expect(() => compactInvoiceNumber('ABCD', '2027-28', 10000000)).toThrow(RangeError);
    expect(compactInvoiceNumber('ABC', '2027-28', 1000000, 'credit_note')).toBe('ABC2728/C1000000');
    expect(() => compactInvoiceNumber('ABCD', '2027-28', 1000000, 'credit_note')).toThrow(RangeError);
  });

  it('rejects a non-positive or fractional sequence', () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(() => compactInvoiceNumber('INV', '2026-27', bad)).toThrow(RangeError);
      expect(() => legacyInvoiceNumber('INV', '2026-27', bad)).toThrow(RangeError);
    }
  });
});

describe('every prefix ≤ 20 characters and sequence ≤ 999 999 gives a Rule 46 number', () => {
  const next = rng(46);
  const prefixes = ['', 'INV', 'ABCD', 'ABCDE', 'A'.repeat(20), 'INV/2026', 'IN V', 'é#&'];
  for (let i = 0; i < 1500; i++) prefixes.push(randomPrefix(next));
  const seqs = [...BOUNDARY_SEQS];
  for (let i = 0; i < 40; i++) seqs.push(1 + Math.floor(next() * 999999));
  const series: GstDocumentSeries[] = ['invoice', 'credit_note', 'debit_note'];

  it(`${prefixes.length} prefixes × ${seqs.length} sequences × ${FYS.length} FYs × 3 series`, () => {
    let checked = 0;
    for (const prefix of prefixes) {
      for (const { fy, start } of FYS) {
        for (const s of series) {
          for (const sequence of seqs) {
            const { number } = invoiceNumberFor({
              prefix,
              financialYear: fy,
              financialYearStart: start,
              sequence,
              series: s,
            });
            if (!RULE_46.test(number) || !IRP_FIRST.test(number)) throw new Error(`${JSON.stringify(prefix)} ${fy} ${sequence} → ${number}`);
            if (!isCompliantInvoiceNumber(number)) throw new Error(number);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(400_000);
  });
});

describe('transition rule (an explicit cut-over; the default has none)', () => {
  it('FY 2026-27 keeps the current shape while it fits, compact past it', () => {
    const at = (prefix: string, sequence: number) =>
      invoiceNumberFor({ prefix, financialYear: '2026-27', financialYearStart: 4, sequence, compactFrom: APRIL_2027 });
    expect(at('INV', 1)).toEqual({ number: 'INV/2026-27/0001', format: 'legacy' });
    expect(at('INV', 9999)).toEqual({ number: 'INV/2026-27/9999', format: 'legacy' });
    expect(at('INV', 10000)).toEqual({ number: 'INV2627/010000', format: 'compact' });
    expect(at('', 1).number).toBe('INV/2026-27/0001');
    // A short prefix keeps the old shape further.
    expect(at('A', 99999)).toEqual({ number: 'A/2026-27/99999', format: 'legacy' });
    // A long prefix switches immediately.
    expect(at('INVO', 1)).toEqual({ number: 'INVO2627/000001', format: 'compact' });
    expect(at('RESTO-KOL', 1)).toEqual({ number: 'REST2627/000001', format: 'compact' });
    // A prefix outside the charset switches too.
    expect(at('IN V', 1)).toEqual({ number: 'INV2627/000001', format: 'compact' });
    // So does one the e-invoice schema would refuse (leading 0 or separator).
    expect(at('0A', 1)).toEqual({ number: 'A2627/000001', format: 'compact' });
    expect(at('/A', 1)).toEqual({ number: 'A2627/000001', format: 'compact' });
    // A short prefix with a separator still fits the old shape this year.
    expect(at('R-1', 1)).toEqual({ number: 'R-1/2026-27/0001', format: 'legacy' });
  });

  it('from FY 2027-28 every number is compact', () => {
    expect(
      invoiceNumberFor({ prefix: 'INV', financialYear: '2027-28', financialYearStart: 4, sequence: 1, compactFrom: APRIL_2027 }),
    ).toEqual({ number: 'INV2728/000001', format: 'compact' });
  });

  it('notes are always compact (no legacy note series exists)', () => {
    expect(
      invoiceNumberFor({
        prefix: 'INV',
        financialYear: '2026-27',
        financialYearStart: 4,
        sequence: 1,
        series: 'credit_note',
        compactFrom: APRIL_2027,
      }).number,
    ).toBe('INV2627/C000001');
  });
});

describe('uniqueness within a financial year across the switch', () => {
  it('one continuous counter, 1..999 999, default prefix: no number repeats', () => {
    const seen = new Set<string>();
    let legacy = 0;
    for (let sequence = 1; sequence <= 999_999; sequence++) {
      const r = invoiceNumberFor({
        prefix: 'INV',
        financialYear: '2026-27',
        financialYearStart: 4,
        sequence,
        compactFrom: APRIL_2027,
      });
      if (r.format === 'legacy') legacy++;
      seen.add(r.number);
    }
    expect(legacy).toBe(9999);
    expect(seen.size).toBe(999_999);
  });

  it('the prefix changing mid-year (old long → new short → back) never reuses a number', () => {
    const next = rng(2627);
    const prefixes = ['INV', 'A', 'RESTO-KOL', 'INV/KOL', 'ABCD', 'AB12', 'A/B', ''];
    const seen = new Set<string>();
    let prefix = 'INV';
    for (let sequence = 1; sequence <= 200_000; sequence++) {
      if (next() < 0.001) prefix = prefixes[Math.floor(next() * prefixes.length)]!;
      const { number } = invoiceNumberFor({
        prefix,
        financialYear: '2026-27',
        financialYearStart: 4,
        sequence,
        compactFrom: APRIL_2027,
      });
      if (seen.has(number)) throw new Error(`reused ${number}`);
      seen.add(number);
    }
  });

  it('the old and compact shapes cannot produce the same string', () => {
    // Legacy always has at least two `/`; compact has exactly one.
    const next = rng(16);
    for (let i = 0; i < 20_000; i++) {
      const prefix = randomPrefix(next);
      const sequence = 1 + Math.floor(next() * 999999);
      const legacy = legacyInvoiceNumber(prefix || 'INV', '2026-27', sequence);
      const compact = compactInvoiceNumber(prefix, '2026-27', 1 + Math.floor(next() * 999999));
      expect(legacy.split('/').length).toBeGreaterThanOrEqual(3);
      expect(compact.split('/').length).toBe(2);
      expect(legacy).not.toBe(compact);
    }
  });

  it('credit and debit notes cannot collide with invoices in the same FY', () => {
    const invoices = new Set<string>();
    const notes = new Set<string>();
    for (const prefix of ['INV', 'A', 'ABCD', 'CN', 'C', 'D', 'RESTO-KOL']) {
      for (let sequence = 1; sequence <= 20_000; sequence++) {
        for (const { fy, start } of FYS.slice(0, 2)) {
          invoices.add(invoiceNumberFor({ prefix, financialYear: fy, financialYearStart: start, sequence }).number);
          for (const series of ['credit_note', 'debit_note'] as const) {
            notes.add(
              invoiceNumberFor({ prefix, financialYear: fy, financialYearStart: start, sequence, series }).number,
            );
          }
        }
      }
    }
    for (const n of notes) expect(invoices.has(n)).toBe(false);
    // ~840k numbers: past vitest's 5 s default on a loaded machine.
  }, 30_000);

  it('compact numbers from different FYs never collide (the FY is a fixed 4 digits)', () => {
    const a = new Set<string>();
    for (const prefix of ['A', 'A2', 'A26', 'A262']) {
      for (const fy of ['2627', '2728'].map((s) => `20${s.slice(0, 2)}-${s.slice(2)}`)) {
        for (let sequence = 1; sequence <= 2000; sequence++) a.add(compactInvoiceNumber(prefix, fy, sequence));
      }
    }
    // Same prefix+FY head can only come from the same (prefix, FY) pair.
    expect(a.size).toBe(4 * 2 * 2000);
  });
});

describe('switching the FY start from January to April (Indian default, 2026-10)', () => {
  // A business that numbered on the calendar year (`2026`) moves to April–March
  // (`2026-27`). Counters are keyed by the FY label, so the new year starts its
  // own counter at 1. Proof that nothing the new series issues equals a number
  // the old series already issued, for every invoice/note series, prefix shape
  // and digit-count boundary, over every realistic year.
  const prefixes = ['INV', '', 'A', 'ABCD', 'RESTO-KOL', 'INV/2026', 'C', 'D', '2026'];
  const seqs = [...BOUNDARY_SEQS, 2, 42, 1234, 12345];
  const series: GstDocumentSeries[] = ['invoice', 'credit_note', 'debit_note'];
  const years = Array.from({ length: 2099 - 2024 + 1 }, (_, i) => 2024 + i);

  it('the two label shapes never coincide, so the counters never share a row', () => {
    const calendar = new Set(years.map((y) => financialYearLabel(1, y, 6)));
    for (const y of years) {
      for (const month of [1, 3, 4, 12]) {
        expect(calendar.has(financialYearLabel(4, y, month))).toBe(false);
      }
    }
  });

  it('no number issued on the calendar year equals one issued on April–March', () => {
    const issued = new Set<string>();
    for (const y of years) {
      for (const prefix of prefixes) {
        for (const s of series) {
          for (const sequence of seqs) {
            issued.add(
              invoiceNumberFor({ prefix, financialYear: String(y), financialYearStart: 1, sequence, series: s })
                .number,
            );
          }
        }
      }
    }
    let checked = 0;
    for (const y of years) {
      const fy = financialYearLabel(4, y, 4);
      for (const prefix of prefixes) {
        for (const s of series) {
          for (const sequence of seqs) {
            const { number } = invoiceNumberFor({
              prefix,
              financialYear: fy,
              financialYearStart: 4,
              sequence,
              series: s,
            });
            if (issued.has(number)) throw new Error(`${fy} ${prefix} ${s} ${sequence} reuses ${number}`);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(30_000);
  });

  it('the switch month: October 2026 is `2026` before and `2026-27` after', () => {
    expect(financialYearLabel(1, 2026, 10)).toBe('2026');
    expect(financialYearLabel(4, 2026, 10)).toBe('2026-27');
    // The first number after the switch restarts at 1 in its own series.
    expect(
      invoiceNumberFor({ prefix: 'INV', financialYear: '2026', financialYearStart: 1, sequence: 1 }).number,
    ).toBe('INV2026/000001');
    expect(
      invoiceNumberFor({ prefix: 'INV', financialYear: '2026-27', financialYearStart: 4, sequence: 1 }).number,
    ).toBe('INV2627/000001');
  });

  it('switching back (April → January) lands on the calendar counter again, which only counts up', () => {
    // Same label → same counter row → the next sequence is lastNumber + 1.
    expect(financialYearLabel(1, 2026, 11)).toBe(financialYearLabel(1, 2026, 2));
  });
});
