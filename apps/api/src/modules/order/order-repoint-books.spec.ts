/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- private static reached through a cast; jest mock args are untyped */
/**
 * RX-29: a merge or split moves stock ledger rows to another order, and each
 * order's COGS comes from its own rows, so both orders' books are re-armed in
 * the same transaction (`repointStockRows`). Nothing moved = no touch.
 */
jest.mock('src/modules/inventory', () => ({
  // The pure flag reader the order service reads through the barrel.
  inventoryFlagsOf: jest.requireActual('src/modules/inventory/inventory-flags')
    .inventoryFlagsOf,
  RefundRestockService: class RefundRestockService {},
}));
jest.mock('./order.gateway', () => ({ OrderGateway: class OrderGateway {} }));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  // The pure helpers the order service reads through the barrel.
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
  // ORD-4: the payment service takes the credit-note allocator from the barrel.
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));
import { OrderService } from './order.service';

type Repoint = (
  tx: unknown,
  businessId: string,
  fromOrderId: string,
  toOrderId: string,
  lineIds: readonly string[],
) => Promise<void>;
const repoint = (OrderService as unknown as { repointStockRows: Repoint })
  .repointStockRows;

function tx(count: number) {
  return {
    stockTransaction: { updateMany: jest.fn().mockResolvedValue({ count }) },
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
}

describe('OrderService.repointStockRows (RX-29 books)', () => {
  it('re-arms both orders’ books after moving their stock rows', async () => {
    const t = tx(2);
    await repoint(t, 'b1', 'o-from', 'o-to', ['l1', 'l2']);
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
    await repoint(none, 'b1', 'o-from', 'o-to', ['l1']);
    expect(none.$executeRaw).not.toHaveBeenCalled();
    const empty = tx(0);
    await repoint(empty, 'b1', 'o-from', 'o-to', []);
    expect(empty.stockTransaction.updateMany).not.toHaveBeenCalled();
  });
});
