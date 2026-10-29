// CH-10: the `GET …/orders` filters as one spec: each rule gives both its
// Prisma `where` fragment and its SQL condition over `orders o`, so the list
// (`orderFiltersWhere`) and the summary (`orderFiltersSql`) can't drift.
// Rule order is the old key and condition order (same SQL as before).
import type { BusinessId } from '@ocopus/domain';
import { Prisma } from '@prisma/client';
import type { OrderListFilters } from '../interfaces/order-service.interface';

type Filters = OrderListFilters;
type EqualityKey = 'status' | 'paymentStatus' | 'orderType';
type DateKey = 'fromDate' | 'toDate' | 'completedFrom' | 'completedTo';

/** One filter: its Prisma `where` fragment and its SQL conditions. */
interface OrderFilterRule {
  /** The fragment to merge into the `where`, or null when unset. */
  where(f: Filters): Prisma.OrderWhereInput | null;
  /** The SQL conditions it adds (none when unset). */
  sql(f: Filters): Prisma.Sql[];
}

/** One bound of a date range: the filter, its Prisma operator and SQL operator. */
interface DateBound {
  key: DateKey;
  op: 'gte' | 'lte' | 'lt';
  sqlOp: '>=' | '<=' | '<';
}

/** A date range on one column: both bounds optional. */
interface DateRangeRule {
  field: 'createdAt' | 'actualCompletionTime';
  column: string;
  lower: DateBound;
  upper: DateBound;
}

/** `field = value` when the filter is set (truthy). */
function equalityRule(key: EqualityKey, column: string): OrderFilterRule {
  return {
    where: (f) => (f[key] ? { [key]: f[key] } : null),
    sql: (f) =>
      f[key] ? [Prisma.sql`o.${Prisma.raw(column)} = ${f[key]}`] : [],
  };
}

function boundSql(column: string, bound: DateBound, f: Filters): Prisma.Sql[] {
  const value = f[bound.key];
  if (!value) return [];
  return [Prisma.sql`o.${Prisma.raw(`${column} ${bound.sqlOp}`)} ${value}`];
}

/** Completion and creation windows: `{ gte?, lte?|lt? }` when either is set. */
function dateRangeRule(range: DateRangeRule): OrderFilterRule {
  const { field, column, lower, upper } = range;
  return {
    where: (f) => {
      const from = f[lower.key];
      const to = f[upper.key];
      if (!from && !to) return null;
      return {
        [field]: {
          ...(from && { [lower.op]: from }),
          ...(to && { [upper.op]: to }),
        },
      };
    },
    sql: (f) => [...boundSql(column, lower, f), ...boundSql(column, upper, f)],
  };
}

/** RX-20: the order's salesperson, or a line they sold. */
const salespersonRule: OrderFilterRule = {
  where: (f) =>
    f.salesStaffId
      ? {
          OR: [
            { salesStaffId: f.salesStaffId },
            { items: { array_contains: [{ soldBy: f.salesStaffId }] } },
          ],
        }
      : null,
  sql: (f) =>
    f.salesStaffId
      ? [
          Prisma.sql`(o.sales_staff_id = ${f.salesStaffId} OR o.items @> ${JSON.stringify([{ soldBy: f.salesStaffId }])}::jsonb)`,
        ]
      : [],
};

/**
 * Every list filter, in order. Completion bounds (BE-ORD-02) read
 * `actualCompletionTime`: `completedFrom` inclusive, `completedTo` exclusive.
 */
const ORDER_FILTER_RULES: readonly OrderFilterRule[] = [
  equalityRule('status', 'status'),
  equalityRule('paymentStatus', 'payment_status'),
  equalityRule('orderType', 'order_type'),
  dateRangeRule({
    field: 'createdAt',
    column: 'created_at',
    lower: { key: 'fromDate', op: 'gte', sqlOp: '>=' },
    upper: { key: 'toDate', op: 'lte', sqlOp: '<=' },
  }),
  dateRangeRule({
    field: 'actualCompletionTime',
    column: 'actual_completion_time',
    lower: { key: 'completedFrom', op: 'gte', sqlOp: '>=' },
    upper: { key: 'completedTo', op: 'lt', sqlOp: '<' },
  }),
  salespersonRule,
];

/**
 * Prisma `where` for the `GET …/orders` filters. Always tenant-scoped and
 * excluding soft-deleted orders.
 */
export function orderFiltersWhere(
  businessId: BusinessId,
  f?: Filters,
): Prisma.OrderWhereInput {
  const where: Prisma.OrderWhereInput = { businessId, deletedAt: null };
  if (!f) return where;
  for (const rule of ORDER_FILTER_RULES) Object.assign(where, rule.where(f));
  return where;
}

/** The same filters as {@link orderFiltersWhere}, as SQL over `orders o`. */
export function orderFiltersSql(
  businessId: BusinessId,
  f?: Filters,
): Prisma.Sql {
  const conds: Prisma.Sql[] = [
    Prisma.sql`o.business_id = ${businessId}`,
    Prisma.sql`o.deleted_at IS NULL`,
  ];
  if (f) conds.push(...ORDER_FILTER_RULES.flatMap((rule) => rule.sql(f)));
  return Prisma.join(conds, ' AND ');
}
