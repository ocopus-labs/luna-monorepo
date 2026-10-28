// CH-7: what must hold before an order moves to another table.
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { OrderTransferContext } from 'src/lib/orders/order-lifecycle';
import { assertAppOrderEditable } from '../order-aggregator';
import type {
  LockedOrder,
  TransferOrderInput,
} from '../interfaces/order-table-ops.interface';

/** An open, editable order on a table; answers that table's id. */
export function assertTransferable(order: LockedOrder): string {
  if (order.status === 'completed' || order.status === 'cancelled') {
    throw new BadRequestException(`Cannot transfer a ${order.status} order`);
  }
  assertAppOrderEditable(order);

  if (!order.tableId) {
    throw new BadRequestException('Order is not assigned to a table');
  }
  return order.tableId;
}

/**
 * The order is already on the target table: a replay of a transfer already
 * in effect is a no-op (true); a live request is refused.
 */
export function transferAlreadyApplied(
  input: TransferOrderInput,
  sourceTableId: string,
): boolean {
  if (sourceTableId !== input.dto.targetTableId) return false;
  if (input.offline) {
    input.offline.noop = true;
    return true;
  }
  throw new BadRequestException('Order is already on this table');
}

/** The core refuses a transfer no table pack handled (`beforeTransfer`). */
export function requireTransferTarget(transfer: OrderTransferContext): {
  tableNumber: string;
} {
  if (!transfer.target) {
    throw new NotFoundException(
      `Table with ID ${transfer.targetTableId} not found`,
    );
  }
  return transfer.target;
}
