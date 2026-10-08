import { Prisma } from '@prisma/client';
import { EXPENSE_STATUSES } from '@ocopus/domain';
import type {
  ExpenseCategoryTotalDto,
  ExpenseMonthTotalDto,
  ExpenseRowDto,
  ExpenseStatusCountsDto,
  ExpenseSummaryDto,
} from './dto';

/**
 * Pure folds for the expense finance reads (BE-FIN-08), kept apart from the
 * service so the money arithmetic is unit-tested without Prisma.
 *
 * Every amount is summed in minor units (paise) from `Decimal` sums, then
 * returned in major units; rejected spend never reaches the headline, the
 * category bars or the monthly trend.
 */

/** Minor units of a Prisma `Decimal | number | string | null`, exactly. */
export function toMinor(value: unknown): number {
  if (value === null || value === undefined) return 0;
  try {
    return new Prisma.Decimal(value as Prisma.Decimal.Value)
      .mul(100)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
      .toNumber();
  } catch {
    return 0;
  }
}

export const fromMinor = (minor: number): number => minor / 100;

/** `YYYY-MM-DD` of a `@db.Date` value (Prisma hands it back as UTC midnight). */
export function dateKeyOf(value: Date | null | undefined): string | null {
  if (!value || Number.isNaN(value.getTime())) return null;
  return value.toISOString().slice(0, 10);
}

/** The `@db.Date` value for a `YYYY-MM-DD` key. */
export function dateFromKey(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

export interface StatusGroup {
  status: string;
  amount: unknown;
  count: number;
}

export interface CategoryGroup {
  categoryId: string;
  amount: unknown;
  count: number;
}

export interface DayGroup {
  expenseDate: Date;
  status: string;
  amount: unknown;
}

export interface CategoryInfo {
  id: string;
  name: string;
  color: string;
}

const COUNTED = new Set<string>([
  EXPENSE_STATUSES.PENDING,
  EXPENSE_STATUSES.APPROVED,
  EXPENSE_STATUSES.PAID,
]);

export function foldStatusCounts(
  groups: readonly { status: string; count: number }[],
): ExpenseStatusCountsDto {
  const counts: ExpenseStatusCountsDto = {
    all: 0,
    pending: 0,
    approved: 0,
    paid: 0,
    rejected: 0,
  };
  for (const g of groups) {
    counts.all += g.count;
    if (g.status in counts && g.status !== 'all') {
      counts[g.status as keyof ExpenseStatusCountsDto] += g.count;
    }
  }
  return counts;
}

export function foldExpenseSummary(input: {
  from: string | null;
  to: string | null;
  currency: string;
  asOf: string;
  byStatus: readonly StatusGroup[];
  byCategory: readonly CategoryGroup[];
  byDay: readonly DayGroup[];
  categories: ReadonlyMap<string, CategoryInfo>;
}): ExpenseSummaryDto {
  const statusMinor: Record<string, number> = {};
  for (const g of input.byStatus) {
    statusMinor[g.status] = (statusMinor[g.status] ?? 0) + toMinor(g.amount);
  }
  const pending = statusMinor[EXPENSE_STATUSES.PENDING] ?? 0;
  const approved = statusMinor[EXPENSE_STATUSES.APPROVED] ?? 0;
  const paid = statusMinor[EXPENSE_STATUSES.PAID] ?? 0;
  const rejected = statusMinor[EXPENSE_STATUSES.REJECTED] ?? 0;

  const categories: ExpenseCategoryTotalDto[] = input.byCategory
    .map((g) => {
      const info = input.categories.get(g.categoryId);
      return {
        categoryId: g.categoryId,
        name: info?.name ?? 'Unknown',
        color: info?.color ?? 'chart-8',
        amountMinor: toMinor(g.amount),
        count: g.count,
      };
    })
    .filter((c) => c.amountMinor !== 0 || c.count > 0)
    .sort(
      (a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name),
    )
    .map(({ amountMinor, ...rest }) => ({
      ...rest,
      amount: fromMinor(amountMinor),
    }));

  // Legacy name → amount map. Two categories with one name are summed.
  const categoryBreakdown: Record<string, number> = {};
  for (const c of categories) {
    categoryBreakdown[c.name] = fromMinor(
      toMinor(categoryBreakdown[c.name] ?? 0) + toMinor(c.amount),
    );
  }

  const months = new Map<
    string,
    { pending: number; approved: number; paid: number }
  >();
  for (const d of input.byDay) {
    if (!COUNTED.has(d.status)) continue;
    const key = dateKeyOf(d.expenseDate)?.slice(0, 7);
    if (!key) continue;
    const m = months.get(key) ?? { pending: 0, approved: 0, paid: 0 };
    const minor = toMinor(d.amount);
    if (d.status === EXPENSE_STATUSES.PENDING) m.pending += minor;
    else if (d.status === EXPENSE_STATUSES.APPROVED) m.approved += minor;
    else m.paid += minor;
    months.set(key, m);
  }
  const monthlyTrend: ExpenseMonthTotalDto[] = [...months.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, m]) => ({
      month,
      amount: fromMinor(m.pending + m.approved + m.paid),
      pendingAmount: fromMinor(m.pending),
      approvedAmount: fromMinor(m.approved),
      paidAmount: fromMinor(m.paid),
    }));

  return {
    from: input.from,
    to: input.to,
    currency: input.currency,
    asOf: input.asOf,
    totalAmount: fromMinor(pending + approved + paid),
    pendingAmount: fromMinor(pending),
    approvedAmount: fromMinor(approved),
    paidAmount: fromMinor(paid),
    rejectedAmount: fromMinor(rejected),
    counts: foldStatusCounts(input.byStatus),
    categories,
    categoryBreakdown,
    monthlyTrend,
  };
}

/** The Prisma include every expense read uses: names only, never emails. */
export const EXPENSE_INCLUDE = {
  category: { select: { id: true, name: true, color: true, isActive: true } },
  creator: { select: { id: true, name: true } },
  approver: { select: { id: true, name: true } },
  payer: { select: { id: true, name: true } },
} satisfies Prisma.ExpenseInclude;

export type ExpenseWithRefs = Prisma.ExpenseGetPayload<{
  include: typeof EXPENSE_INCLUDE;
}>;

const amountOrNull = (v: unknown): number | null =>
  v === null || v === undefined ? null : fromMinor(toMinor(v));

/** The wire shape of one expense (ExpenseRowDto). */
export function toExpenseRow(e: ExpenseWithRefs): ExpenseRowDto {
  return {
    id: e.id,
    categoryId: e.categoryId,
    category: {
      id: e.category?.id ?? e.categoryId,
      name: e.category?.name ?? 'Unknown',
      color: e.category?.color ?? 'chart-8',
      isActive: e.category?.isActive ?? false,
    },
    title: e.title,
    description: e.description ?? null,
    amount: fromMinor(toMinor(e.amount)),
    currency: e.currency,
    expenseDate: dateKeyOf(e.expenseDate) ?? '',
    paymentMethod: e.paymentMethod as ExpenseRowDto['paymentMethod'],
    vendorName: e.vendorName ?? null,
    vendorContact: e.vendorContact ?? null,
    receiptUrl: e.receiptUrl ?? null,
    receiptNumber: e.receiptNumber ?? null,
    taxAmount: amountOrNull(e.taxAmount),
    taxPercentage:
      e.taxPercentage === null || e.taxPercentage === undefined
        ? null
        : Number(e.taxPercentage),
    isRecurring: e.isRecurring,
    recurringFrequency:
      (e.recurringFrequency as ExpenseRowDto['recurringFrequency']) ?? null,
    recurringEndDate: dateKeyOf(e.recurringEndDate),
    recurringSourceId: e.recurringSourceId ?? null,
    tags: e.tags ?? [],
    status: e.status as ExpenseRowDto['status'],
    notes: e.notes ?? null,
    rejectionReason: e.rejectionReason ?? null,
    pendingApprover:
      e.status === 'pending'
        ? e.pendingApprover === 'owner'
          ? 'owner'
          : 'manager_or_owner'
        : null,
    createdBy: { id: e.createdBy, name: e.creator?.name ?? null },
    createdAt: e.createdAt,
    approvedBy: e.approvedBy
      ? { id: e.approvedBy, name: e.approver?.name ?? null }
      : null,
    approvedAt: e.approvedAt ?? null,
    paidBy: e.paidBy ? { id: e.paidBy, name: e.payer?.name ?? null } : null,
    paidAt: e.paidAt ?? null,
    updatedAt: e.updatedAt,
  };
}

/** Parse a `status` filter (`approved,paid`) into distinct statuses. */
export function parseStatusList(value: string | undefined | null): string[] {
  if (!value) return [];
  return [
    ...new Set(
      value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}
