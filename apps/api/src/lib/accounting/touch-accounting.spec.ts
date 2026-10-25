import { touchAccounting, touchAccountingSql } from 'src/lib/accounting';

describe('touchAccounting (RX-28)', () => {
  it('re-arms one row per document with an upsert that skips already-pending rows', () => {
    const sql = touchAccountingSql({
      businessId: 'b1',
      docType: 'expense',
      docIds: ['e1', 'e1', 'e2'],
    });
    expect(sql.text).toContain(
      'ON CONFLICT (business_id, doc_type, doc_id, version)',
    );
    expect(sql.text).toContain('DO UPDATE SET projected_at = NULL');
    expect(sql.text).toContain(
      'WHERE accounting_outbox.projected_at IS NOT NULL',
    );
    expect(sql.values).toEqual(['b1', 'expense', ['e1', 'e2']]);
  });

  it('refuses an unknown doc type or no ids (a caller bug)', () => {
    expect(() =>
      touchAccountingSql({
        businessId: 'b1',
        docType: 'nope' as never,
        docIds: ['x'],
      }),
    ).toThrow();
    expect(() =>
      touchAccountingSql({ businessId: 'b1', docType: 'expense', docIds: [] }),
    ).toThrow();
  });

  it('runs one statement on the given client; a double without $executeRaw is a no-op', async () => {
    const run = jest.fn().mockResolvedValue(1);
    await touchAccounting(
      { $executeRaw: run },
      { businessId: 'b1', docType: 'sales_invoice', docIds: ['o1'] },
    );
    expect(run).toHaveBeenCalledTimes(1);
    await expect(
      touchAccounting(
        {},
        { businessId: 'b1', docType: 'expense', docIds: ['e1'] },
      ),
    ).resolves.toBeUndefined();
    await touchAccounting(
      { $executeRaw: run },
      { businessId: 'b1', docType: 'expense', docIds: [] },
    );
    expect(run).toHaveBeenCalledTimes(1);
  });
});
