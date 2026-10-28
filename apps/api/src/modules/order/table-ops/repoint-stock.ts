// CH-7: the stock ledger rows of lines that moved to another order (merge,
// split), formerly `OrderService.repointStockRows` (5 positional arguments).
import { touchAccounting } from 'src/lib/accounting';
import type {
  StockRowsMove,
  Tx,
} from '../interfaces/order-table-ops.interface';

/**
 * Re-point the stock ledger rows of lines that moved to another order
 * (merge, split). Reconcile finds rows by line id either way; this keeps
 * the order link on the movements list, the wastage log and the refund
 * restock right.
 */
export async function repointStockRows(
  tx: Tx,
  move: StockRowsMove,
): Promise<void> {
  const { businessId, fromOrderId, toOrderId, lineIds } = move;
  if (!lineIds.length) return;
  const moved = await tx.stockTransaction.updateMany({
    where: {
      businessId,
      orderId: fromOrderId,
      orderLineId: { in: [...lineIds] },
    },
    data: { orderId: toOrderId, reference: toOrderId },
  });
  // RX-29: each order's COGS comes from its stock rows, so both orders'
  // books are re-projected (the rows moved; their dates didn't).
  if (moved?.count) {
    await touchAccounting(tx, {
      businessId,
      docType: 'sales_invoice',
      docIds: [fromOrderId, toOrderId],
    });
  }
}
