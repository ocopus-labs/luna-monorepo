// RX-05 stock revaluation: value moves, quantity doesn't; one `revalue`
// ledger row whose value is the amount exactly; refused (caller bug) when
// nothing is on hand or the value would go below zero.
import { Prisma } from '@prisma/client';
import { postRevaluations } from './stock-ledger';

const D = (v: string | number) => new Prisma.Decimal(v);

function tx(rows: unknown[]) {
  return {
    $queryRaw: jest.fn(async () => rows),
    stockTransaction: { create: jest.fn(async () => ({ id: 'st-1' })) },
  };
}

const rev = (amount: string) => ({
  inventoryItemId: 'i1',
  amount: D(amount),
  sourceType: 'purchase_bill_line' as const,
  sourceId: 'pl1',
  reason: 'Bill price on PB-0001',
  performedBy: 'Meera',
});

describe('postRevaluations', () => {
  it('writes one revalue row: quantity 0, value = the amount, the new average', async () => {
    const t = tx([{ stock_base: D(25), avg_cost_base: D('930.000000') }]);
    const [posted] = await postRevaluations(t as never, 'b1', [rev('200')]);
    expect(posted).toMatchObject({ kind: 'revalue', value: D('200.00') });
    expect(t.stockTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          businessId: 'b1',
          kind: 'revalue',
          type: 'adjust',
          qtyBase: '0',
          quantity: '0',
          value: '200.00',
          unitCostBase: '930.000000',
          stockAfterBase: '25.000',
          sourceType: 'purchase_bill_line',
          sourceId: 'pl1',
        }),
      }),
    );
    // Scoped to the business, guarded on stock > 0 and value ≥ 0.
    const sql = (t.$queryRaw.mock.calls[0] as unknown as [Prisma.Sql])[0];
    expect(sql.sql).toContain('i."business_id" = p.rid');
    expect(sql.sql).toContain('i."stock_base" > 0');
    expect(sql.values).toContain('b1');
  });

  it('skips a zero amount and refuses when the guarded update matches nothing', async () => {
    const none = tx([]);
    await expect(
      postRevaluations(none as never, 'b1', [rev('0')]),
    ).resolves.toEqual([]);
    expect(none.$queryRaw).not.toHaveBeenCalled();
    await expect(
      postRevaluations(none as never, 'b1', [rev('-5')]),
    ).rejects.toMatchObject({ response: { code: 'STOCK_WOULD_GO_NEGATIVE' } });
    expect(none.stockTransaction.create).not.toHaveBeenCalled();
  });
});
