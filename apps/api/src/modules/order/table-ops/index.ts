// CH-7: the table operations OrderService delegates to.
export type { OrderTableOpsDeps } from '../interfaces/order-table-ops.interface';
export { mergeOrders } from './order-merge';
export { splitOrder } from './order-split';
export { transferOrder } from './order-transfer';
