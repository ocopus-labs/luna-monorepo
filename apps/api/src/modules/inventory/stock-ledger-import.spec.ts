import { Prisma } from '@prisma/client';
import { createFakeStockDb } from '../../../test/helpers/fake-stock-db';
import { postMovements } from './stock-ledger';

/**
 * RX-16: opening stock from an import is an `add` at cost, `source_type =
 * 'import'`, one books unit (`stock_movement`) per batch id however many
 * rows, and dated when the caller asks (the opening's go-live day).
 */
const D = (v: number | string) => new Prisma.Decimal(v);

describe('postMovements: import rows (RX-16)', () => {
  const setup = () =>
    createFakeStockDb({
      items: [
        { id: 'a', businessId: 'r-1', stockBase: '0', avgCostBase: '0', displayUnit: 'piece', baseUnit: 'pc', parBase: '0' },
        { id: 'b', businessId: 'r-1', stockBase: '0', avgCostBase: '0', displayUnit: 'piece', baseUnit: 'pc', parBase: '0' },
      ] as never,
    });

  it('posts value at cost, touches the books once for the batch, keeps the date asked for', async () => {
    const db = setup();
    const at = new Date('2026-10-31T18:29:59.000Z');
    const posted = await postMovements(db.client, 'r-1', [
      { inventoryItemId: 'a', kind: 'add', qtyBase: D(12), unitCostBase: D('1150.5'), sourceType: 'import', sourceId: 'batch-1', performedBy: 'Owner', performedAt: at, idempotencyKey: 'import-opening:a' },
      { inventoryItemId: 'b', kind: 'add', qtyBase: D(3), unitCostBase: D('0.375'), sourceType: 'import', sourceId: 'batch-1', performedBy: 'Owner', performedAt: at, idempotencyKey: 'import-opening:b' },
    ]);
    expect(posted.map((p) => p.value.toFixed(2))).toEqual(['13806.00', '1.13']);
    expect(db.stockOf('a')).toBe('12.000');
    expect(db.avgOf('a')).toBe('1150.500000');
    expect(db.ledger.map((r) => [r.sourceType, r.sourceId, r.performedAt, r.idempotencyKey])).toEqual([
      ['import', 'batch-1', at, 'import-opening:a'],
      ['import', 'batch-1', at, 'import-opening:b'],
    ]);
    const touches = (db.client.$executeRaw as jest.Mock).mock.calls
      .map(([q]: [Prisma.Sql]) => q)
      .filter((q: Prisma.Sql) => q.sql.includes('accounting_outbox'));
    expect(touches).toHaveLength(1);
    expect(touches[0].values).toEqual(expect.arrayContaining(['r-1', 'stock_movement', ['batch-1']]));
  });

  it('without a date the row is dated now (the column default)', async () => {
    const db = setup();
    await postMovements(db.client, 'r-1', [
      { inventoryItemId: 'a', kind: 'add', qtyBase: D(1), unitCostBase: D(10), sourceType: 'import', sourceId: 'b2', performedBy: 'Owner' },
    ]);
    expect(Object.prototype.hasOwnProperty.call((db.client.stockTransaction.create as jest.Mock).mock.calls[0][0].data, 'performedAt')).toBe(false);
  });
});
