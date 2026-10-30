// CH-10: the order reads OrderService delegates to (lists, filters, detail,
// badges, stats, salespeople, a table's bills).
export { activeOrders } from './active-orders';
export { activityHoursGranted, orderActivity } from './order-activity';
export { orderCounts, ordersSummary } from './order-aggregates';
export { orderDetail } from './order-detail';
export { orderFiltersSql, orderFiltersWhere } from './order-filters';
export { listOrders } from './order-list';
export {
  exportSalesRegister,
  orderStats,
  peakHours,
  revenueTrends,
  topSellingItems,
} from './order-stats';
export { salespeopleNames, teamSalespeople } from './salespeople';
export { assertWindow } from './stats-window';
export { tableOrders } from './table-orders';
