import { describe, expect, it, vi } from 'vitest';
import {
  fetchGstr2bSummary,
  filterGstr2bRows,
  gstr2bCsvPath,
  gstr2bDocumentPath,
  gstr2bKeys,
  importGstr2b,
  type Gstr2bReconRow,
} from '../src/finance/gstr2b';

const row = (o: Partial<Gstr2bReconRow>): Gstr2bReconRow =>
  ({
    status: 'matched',
    source: 'gstr2b',
    section: 'b2b',
    supplierGstin: '27AAPFU0939F1ZV',
    supplierName: 'Sunrise Textiles',
    docType: 'INV',
    docNumber: 'ST/118',
    docDate: '2026-08-05',
    originalDocNumber: null,
    supplierPeriod: '082026',
    supplierFiledOn: null,
    gstr2b: null,
    books: null,
    difference: null,
    differences: [],
    itcAvailable: true,
    itcReason: null,
    matchedBy: null,
    document: null,
    otherPeriod: null,
    ...o,
  }) as Gstr2bReconRow;

describe('RX-50 gstr2b client', () => {
  it('builds the CSV path with the period and tolerance', () => {
    expect(gstr2bCsvPath('b/1', '2026-08', 1)).toBe(
      '/api/v1/business/b%2F1/tax/gstr2b/export?period=2026-08&tolerance=1',
    );
  });

  it('keys by business, period and tolerance under one prefix', () => {
    const all = gstr2bKeys.all('b1');
    expect(gstr2bKeys.summary('b1', '2026-08', 1).slice(0, all.length)).toEqual(all);
    expect(gstr2bKeys.imports('b1').slice(0, all.length)).toEqual(all);
  });

  it('reads the summary with the tolerance', async () => {
    const GET = vi.fn().mockResolvedValue({
      data: { summary: { period: '2026-08' } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    });
    await expect(
      fetchGstr2bSummary({ api: { GET } } as never, 'b1', '2026-08', 5),
    ).resolves.toMatchObject({ period: '2026-08' });
    expect(GET).toHaveBeenCalledWith('/api/v1/business/{businessId}/tax/gstr2b', {
      params: { path: { businessId: 'b1' }, query: { period: '2026-08', tolerance: 5 } },
    });
  });

  it('uploads every part with the month', async () => {
    const POST = vi.fn().mockResolvedValue({
      data: { rowCount: 3 },
      error: undefined,
      response: new Response(null, { status: 200 }),
    });
    const files = [new File(['{}'], 'a.json'), new File(['{}'], 'b.json')];
    await importGstr2b({ api: { POST } } as never, 'b1', files, '2026-08');
    const body = POST.mock.calls[0][1].body as FormData;
    expect(body.getAll('files')).toHaveLength(2);
    expect(body.get('period')).toBe('2026-08');
  });

  it('filters by verdict and searches supplier, GSTIN, number and reference', () => {
    const rows = [
      row({ status: 'matched', docNumber: 'A1' }),
      row({
        status: 'mismatch',
        docNumber: 'B2',
        supplierName: 'Rangoli',
        supplierGstin: '29AAACR5055K1Z3',
      }),
      row({
        status: 'missing_in_2b',
        source: 'books',
        docNumber: 'C3',
        document: {
          kind: 'bill',
          id: 'bill-1',
          outletId: 'o1',
          outletName: 'MG Road',
          reference: 'PB-0007',
          docNumber: 'C3',
          docDate: '2026-08-01',
          claimPeriod: '2026-08',
        },
      }),
    ];
    expect(filterGstr2bRows(rows, 'all', '')).toHaveLength(3);
    expect(filterGstr2bRows(rows, 'mismatch', '').map((r) => r.docNumber)).toEqual(['B2']);
    expect(filterGstr2bRows(rows, 'all', 'rangoli').map((r) => r.docNumber)).toEqual(['B2']);
    expect(filterGstr2bRows(rows, 'all', '29aaacr').map((r) => r.docNumber)).toEqual(['B2']);
    expect(filterGstr2bRows(rows, 'all', 'pb-0007').map((r) => r.docNumber)).toEqual(['C3']);
  });

  it('opens a document only in its own outlet', () => {
    const doc = {
      kind: 'bill' as const,
      id: 'bill 1',
      outletId: 'o1',
      outletName: 'MG Road',
      reference: 'PB-0007',
      docNumber: 'X',
      docDate: '2026-08-01',
      claimPeriod: '2026-08',
    };
    expect(gstr2bDocumentPath('/retail/mg', doc, 'o1')).toBe('/retail/mg/inventory/bills/bill%201');
    expect(gstr2bDocumentPath('/retail/mg', { ...doc, kind: 'debit_note' }, 'o1')).toBe(
      '/retail/mg/inventory/purchase-returns/bill%201',
    );
    expect(gstr2bDocumentPath('/retail/mg', { ...doc, kind: 'transfer_invoice' }, 'o1')).toBe(
      '/retail/mg/inventory/transfers/bill%201',
    );
    expect(gstr2bDocumentPath('/retail/mg', doc, 'o2')).toBeNull();
    expect(gstr2bDocumentPath('/retail/mg', null, 'o1')).toBeNull();
  });
});
