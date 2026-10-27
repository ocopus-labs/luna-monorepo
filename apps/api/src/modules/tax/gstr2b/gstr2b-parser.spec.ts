import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Gstr2bParseError,
  mergeGstr2bParts,
  parseGstr2b,
} from './gstr2b-parser';

const fixture = (name: string) =>
  readFileSync(join(__dirname, 'fixtures', name), 'utf8');

const reason = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof Gstr2bParseError ? e.reason : 'other';
  }
  return 'none';
};

describe('RX-50 parseGstr2b', () => {
  describe('API 4.x file (document totals, IMS, docRejdata)', () => {
    const p = parseGstr2b(fixture('gstr2b-v4-082026.json'));

    it('reads the statement header', () => {
      expect(p.gstin).toBe('27AAACL1234A1Z9');
      expect(p.period).toBe('2026-08');
      expect(p.version).toBe('4.1');
      expect(p.generatedOn).toBe('2026-09-14');
    });

    it('reads every section into rows, skipping an unreadable supplier', () => {
      const bySection = p.rows.reduce<Record<string, number>>((m, r) => {
        const k = `${r.rejected ? 'rej:' : ''}${r.section}`;
        m[k] = (m[k] ?? 0) + 1;
        return m;
      }, {});
      expect(bySection).toEqual({
        b2b: 4,
        b2ba: 1,
        cdnr: 2,
        cdnra: 1,
        isd: 1,
        impg: 1,
        impgsez: 1,
        'rej:b2b': 1,
      });
      expect(p.skipped).toBe(1);
    });

    it('normalises an invoice (number key, date, heads, supplier)', () => {
      const r = p.rows.find((x) => x.docNumber === 'ST/26-27/0118');
      expect(r).toMatchObject({
        section: 'b2b',
        supplierGstin: '27AAPFU0939F1ZV',
        supplierName: 'SUNRISE TEXTILES',
        supplierPeriod: '082026',
        supplierFiledOn: '2026-09-11',
        docType: 'INV',
        invoiceType: 'R',
        docKey: 'ST2627118',
        docDate: '2026-08-05',
        placeOfSupply: '27',
        reverseCharge: false,
        documentValue: '11800.00',
        taxableValue: '10000.00',
        igst: '0.00',
        cgst: '900.00',
        sgst: '900.00',
        cess: '0.00',
        itcAvailable: true,
        itcReason: null,
      });
    });

    it('keeps why ITC is not available', () => {
      expect(p.rows.find((x) => x.docNumber === 'RF-2050')).toMatchObject({
        itcAvailable: false,
        itcReason: 'place_of_supply',
      });
      // Rejected on IMS: never available, whatever `itcavl` says.
      expect(p.rows.find((x) => x.docNumber === 'GT/550')).toMatchObject({
        rejected: true,
        itcAvailable: false,
        itcReason: 'ims_rejected',
      });
    });

    it('reads amendments with the document they amend', () => {
      expect(p.rows.find((x) => x.section === 'b2ba')).toMatchObject({
        docNumber: 'SB/77A',
        originalDocNumber: 'SB/77',
        originalDocKey: 'SB77',
        originalDocDate: '2026-07-28',
      });
      expect(p.rows.find((x) => x.section === 'cdnra')).toMatchObject({
        docType: 'CN',
        docNumber: 'RFC-11R',
        originalDocNumber: 'RFC-11',
        igst: '90.00',
      });
    });

    it('reads credit and debit notes by their type', () => {
      const notes = p.rows.filter((x) => x.section === 'cdnr');
      expect(notes.map((n) => [n.docNumber, n.docType])).toEqual([
        ['SC/26-27/009', 'CN'],
        ['SD/26-27/002', 'DN'],
      ]);
    });

    it('reads ISD documents and bills of entry', () => {
      expect(p.rows.find((x) => x.section === 'isd')).toMatchObject({
        docType: 'ISDI',
        supplierGstin: '27AADCB2230M1ZT',
        cgst: '120.00',
        itcAvailable: true,
      });
      expect(p.rows.find((x) => x.section === 'impg')).toMatchObject({
        docType: 'BOE',
        supplierGstin: null,
        docNumber: '7712345',
        docDate: '2026-08-18',
        portCode: 'INNSA1',
        taxableValue: '50000.00',
        igst: '9000.00',
        itcAvailable: true,
      });
      expect(p.rows.find((x) => x.section === 'impgsez')).toMatchObject({
        supplierGstin: '07AAACT2727Q1ZY',
        portCode: 'INDEL4',
      });
    });
  });

  describe('API 1.0–3.0 file (item-wise tax, no wrapper)', () => {
    const p = parseGstr2b(fixture('gstr2b-v1-072026.json'));

    it('sums the items, half-up to the paisa', () => {
      expect(p.period).toBe('2026-07');
      const r = p.rows.find((x) => x.docNumber === 'SB/77');
      expect(r).toMatchObject({
        taxableValue: '1000.01',
        cgst: '78.00',
        sgst: '78.00',
        igst: '0.00',
      });
    });

    it('reads strings as amounts, reverse charge and the s.16(4) reason', () => {
      expect(p.rows.find((x) => x.docNumber === 'SB/80')).toMatchObject({
        documentValue: '590.00',
        taxableValue: '500.00',
        cgst: '45.00',
        reverseCharge: true,
        itcAvailable: false,
        itcReason: 'time_limit',
      });
    });

    it('skips a document with no number or an impossible date', () => {
      expect(p.rows).toHaveLength(2);
      expect(p.skipped).toBe(2);
    });
  });

  it('reads the GSP double wrapper', () => {
    const inner = JSON.parse(fixture('gstr2b-v1-072026.json')) as unknown;
    const p = parseGstr2b(JSON.stringify({ data: { data: inner } }));
    expect(p.rows).toHaveLength(2);
  });

  it('refuses what is not a GSTR-2B', () => {
    expect(reason(() => parseGstr2b('{nope'))).toBe('not_json');
    expect(reason(() => parseGstr2b('{"gstin":"27AAACL1234A1Z9"}'))).toBe(
      'not_gstr2b',
    );
    // A GSTR-1 file (fp, no rtnprd).
    expect(
      reason(() =>
        parseGstr2b('{"gstin":"27AAACL1234A1Z9","fp":"082026","b2b":[]}'),
      ),
    ).toBe('not_gstr2b');
    expect(
      reason(() =>
        parseGstr2b('{"gstin":"27AAACL1234A1Z8","rtnprd":"082026"}'),
      ),
    ).toBe('gstin_invalid');
    expect(
      reason(() =>
        parseGstr2b('{"gstin":"27AAACL1234A1Z9","rtnprd":"2026-08"}'),
      ),
    ).toBe('period_invalid');
  });

  it('accepts a BOM and an empty month', () => {
    const p = parseGstr2b(
      String.fromCharCode(0xfeff) +
        '{"data":{"gstin":"27aaacl1234a1z9","rtnprd":"092026","docdata":{}}}',
    );
    expect(p).toMatchObject({ gstin: '27AAACL1234A1Z9', rows: [], skipped: 0 });
  });

  describe('mergeGstr2bParts', () => {
    const a = parseGstr2b(fixture('gstr2b-v4-082026.json'));

    it('counts a document in two parts once', () => {
      const merged = mergeGstr2bParts([a, a]);
      expect(merged.rows).toHaveLength(a.rows.length);
      expect(merged.skipped).toBe(2);
    });

    it('refuses parts of different statements', () => {
      const b = parseGstr2b(fixture('gstr2b-v1-072026.json'));
      expect(reason(() => mergeGstr2bParts([a, b]))).toBe('parts_differ');
    });

    it('keeps two numbers that only the loose key would merge', () => {
      const inv = (inum: string) => ({
        inum,
        dt: '05-08-2026',
        itcavl: 'Y',
        txval: 100,
        cgst: 9,
        sgst: 9,
      });
      const p = parseGstr2b(
        JSON.stringify({
          gstin: '27AAACL1234A1Z9',
          rtnprd: '082026',
          docdata: {
            b2b: [{ ctin: '27AAPFU0939F1ZV', inv: [inv('1/23'), inv('12/3')] }],
          },
        }),
      );
      expect(mergeGstr2bParts([p]).rows.map((r) => r.docNumber)).toEqual([
        '1/23',
        '12/3',
      ]);
    });
  });

  it('prefers the items when a ≤3.0 document carries only a lone head', () => {
    const p = parseGstr2b(
      JSON.stringify({
        gstin: '27AAACL1234A1Z9',
        rtnprd: '072026',
        docdata: {
          b2b: [
            {
              ctin: '27AAPFU0939F1ZV',
              inv: [
                {
                  inum: 'L1',
                  dt: '05-07-2026',
                  itcavl: 'Y',
                  cess: 0,
                  items: [{ txval: 100, cgst: 9, sgst: 9 }],
                },
              ],
            },
          ],
        },
      }),
    );
    expect(p.rows[0]).toMatchObject({ taxableValue: '100.00', cgst: '9.00' });
  });
});
