// RX-06 purchase returns in the stock ledger: quantity and value leave
// together, the rest of the stock keeps the rest of the value (the average of
// what stays), one `purchase_return` row whose value is −value exactly;
// refused when the guarded update matches nothing (more than on hand).
import { Prisma } from '@prisma/client';
import { postPurchaseReturns } from './stock-ledger';

const D = (v: string | number) => new Prisma.Decimal(v);

function tx(rows: unknown[]) {
  return {
    $queryRaw: jest.fn(async () => rows),
    stockTransaction: { create: jest.fn(async () => ({ id: 'st-1' })) },
  };
}

const ret = (qty: string, value: string) => ({
  inventoryItemId: 'i1',
  qtyBase: D(qty),
  value: D(value),
  sourceId: 'prl1',
  reason: 'Returned to supplier on INV2627/D000001',
  reference: 'INV2627/D000001',
  performedBy: 'Meera',
});

describe('postPurchaseReturns', () => {
  it('writes one purchase_return row: −qty, −value exactly, the new average', async () => {
    const t = tx([
      { stock_base: D(22), prev_stock: D(25), avg_cost_base: D('944.545455') },
    ]);
    const [posted] = await postPurchaseReturns(t as never, 'b1', [
      ret('3', '2820.00'),
    ]);
    expect(posted).toMatchObject({ kind: 'purchase_return' });
    expect(posted.value.toFixed(2)).toBe('-2820.00');
    expect(t.stockTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          businessId: 'b1',
          kind: 'purchase_return',
          type: 'remove',
          quantity: '3.000',
          qtyBase: '-3.000',
          previousStock: '25.000',
          newStock: '22.000',
          value: '-2820.00',
          unitCostBase: '940.000000',
          sourceType: 'purchase_return_line',
          sourceId: 'prl1',
          reference: 'INV2627/D000001',
        }),
      }),
    );
    const sql = (t.$queryRaw.mock.calls[0] as unknown as [Prisma.Sql])[0];
    // Scoped, never below zero, the average of what stays.
    expect(sql.sql).toContain('i."business_id" = p.rid');
    expect(sql.sql).toContain('i."stock_base" - p.qty >= 0');
    expect(sql.sql).toContain('(i."stock_base" * i."avg_cost_base" - p.value)');
    expect(sql.values).toContain('b1');
  });

  it('skips nothing-to-move and refuses when the guarded update matches nothing', async () => {
    const none = tx([]);
    await expect(
      postPurchaseReturns(none as never, 'b1', [ret('0', '0')]),
    ).resolves.toEqual([]);
    expect(none.$queryRaw).not.toHaveBeenCalled();
    await expect(
      postPurchaseReturns(none as never, 'b1', [ret('5', '100')]),
    ).rejects.toMatchObject({ response: { code: 'STOCK_WOULD_GO_NEGATIVE' } });
    expect(none.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('moves items in id order (the order every stock writer locks)', async () => {
    const t = tx([{ stock_base: D(1), prev_stock: D(2), avg_cost_base: D(1) }]);
    await postPurchaseReturns(t as never, 'b1', [
      { ...ret('1', '1'), inventoryItemId: 'z' },
      { ...ret('1', '1'), inventoryItemId: 'a' },
    ]);
    const ids = t.$queryRaw.mock.calls.map(
      (c) => (c as unknown as [Prisma.Sql])[0].values[0],
    );
    expect(ids).toEqual(['a', 'z']);
  });
});
