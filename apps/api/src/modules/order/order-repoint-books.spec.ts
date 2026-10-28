/* eslint-disable @typescript-eslint/no-unsafe-member-access -- jest mock args are untyped */
/**
 * RX-29: a merge or split moves stock ledger rows to another order, and each
 * order's COGS comes from its own rows, so both orders' books are re-armed in
 * the same transaction (`repointStockRows`). Nothing moved = no touch.
 */
import { repointStockRows } from './table-ops/repoint-stock';

// CH-7: the helper moved out of OrderService and takes an options object.
type RepointTx = Parameters<typeof repointStockRows>[0];
const move = (lineIds: string[]) => ({
  businessId: 'b1',
  fromOrderId: 'o-from',
  toOrderId: 'o-to',
  lineIds,
});

function tx(count: number) {
  return {
    stockTransaction: { updateMany: jest.fn().mockResolvedValue({ count }) },
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
}

describe('repointStockRows (RX-29 books)', () => {
  it('re-arms both orders’ books after moving their stock rows', async () => {
    const t = tx(2);
    await repointStockRows(t as unknown as RepointTx, move(['l1', 'l2']));
    expect(t.stockTransaction.updateMany).toHaveBeenCalledWith({
      where: {
        businessId: 'b1',
        orderId: 'o-from',
        orderLineId: { in: ['l1', 'l2'] },
      },
      data: { orderId: 'o-to', reference: 'o-to' },
    });
    expect(t.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = t.$executeRaw.mock.calls[0][0] as {
      sql: string;
      values: unknown[];
    };
    expect(sql.sql).toContain('accounting_outbox');
    expect(sql.values).toEqual(
      expect.arrayContaining(['b1', 'sales_invoice', ['o-from', 'o-to']]),
    );
  });

  it('touches nothing when no row moved, or no line was named', async () => {
    const none = tx(0);
    await repointStockRows(none as unknown as RepointTx, move(['l1']));
    expect(none.$executeRaw).not.toHaveBeenCalled();
    const empty = tx(0);
    await repointStockRows(empty as unknown as RepointTx, move([]));
    expect(empty.stockTransaction.updateMany).not.toHaveBeenCalled();
  });
});
