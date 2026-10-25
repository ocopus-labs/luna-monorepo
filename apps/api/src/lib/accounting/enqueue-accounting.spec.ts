import { ACCOUNTING_DOC_TYPES, type AccountingDocType } from '@ocopus/domain';
import { enqueueAccounting } from 'src/lib/accounting';

function fakeTx() {
  const createMany = jest.fn().mockResolvedValue({ count: 1 });
  return { tx: { accountingOutbox: { createMany } } as never, createMany };
}

describe('enqueueAccounting', () => {
  it('writes one row on the given transaction, version 1 by default, skipping duplicates', async () => {
    const { tx, createMany } = fakeTx();
    await enqueueAccounting(tx, {
      businessId: 'b1',
      docType: 'purchase_bill',
      docId: 'pb1',
    });
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenCalledWith({
      data: [
        {
          businessId: 'b1',
          docType: 'purchase_bill',
          docId: 'pb1',
          version: 1,
        },
      ],
      skipDuplicates: true,
    });
  });

  it('carries an explicit version for an edited document', async () => {
    const { tx, createMany } = fakeTx();
    await enqueueAccounting(tx, {
      businessId: 'b1',
      docType: 'sales_invoice',
      docId: 'o1',
      version: 3,
    });
    expect(createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ version: 3 })],
      }),
    );
  });

  it('accepts every reserved document type', async () => {
    for (const docType of ACCOUNTING_DOC_TYPES) {
      const { tx, createMany } = fakeTx();
      await enqueueAccounting(tx, { businessId: 'b1', docType, docId: 'd' });
      expect(createMany).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    [{ businessId: 'b1', docType: 'invoice' as AccountingDocType, docId: 'd' }],
    [
      {
        businessId: 'b1',
        docType: 'expense' as AccountingDocType,
        docId: 'd',
        version: 0,
      },
    ],
    [
      {
        businessId: 'b1',
        docType: 'expense' as AccountingDocType,
        docId: 'd',
        version: 1.5,
      },
    ],
    [{ businessId: '', docType: 'expense' as AccountingDocType, docId: 'd' }],
    [{ businessId: 'b1', docType: 'expense' as AccountingDocType, docId: '' }],
  ])('refuses a bad reference without writing: %j', async (doc) => {
    const { tx, createMany } = fakeTx();
    await expect(enqueueAccounting(tx, doc)).rejects.toThrow();
    expect(createMany).not.toHaveBeenCalled();
  });
});
