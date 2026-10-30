import { Prisma } from '@prisma/client';
import type {
  CustomerReceiptMethod,
  CustomerReceiptStatus,
} from '@ocopus/domain';
import { dec } from 'src/lib/inventory';
import type { CustomerReceiptMethodTotalDto } from './dto/receivables.dto';

/** RX-31b + UI-4c: the receipts list filters (all from the URL). */
export interface ReceiptListFilters {
  customerId?: string;
  from?: string;
  to?: string;
  method?: CustomerReceiptMethod;
  status?: CustomerReceiptStatus;
  advance?: boolean;
}

/** `receivedOn` between two `YYYY-MM-DD` keys (either side optional). */
function receivedOnRange(
  from?: string,
  to?: string,
): Prisma.CustomerReceiptWhereInput {
  if (!from && !to) return {};
  return {
    receivedOn: {
      ...(from && { gte: new Date(`${from}T00:00:00.000Z`) }),
      ...(to && { lte: new Date(`${to}T00:00:00.000Z`) }),
    },
  };
}

/** Active / voided, or "advance left" (which wins: a voided receipt has none). */
function statusWhere(
  f: ReceiptListFilters,
  amountField: Prisma.FieldRef<'CustomerReceipt', 'Decimal'>,
): Prisma.CustomerReceiptWhereInput {
  if (f.advance) {
    return {
      voidedAt: null,
      allocatedAmount: { lt: amountField },
    };
  }
  if (f.status === 'active') return { voidedAt: null };
  if (f.status === 'voided') return { voidedAt: { not: null } };
  return {};
}

/**
 * The receipts matching the list's filters, always scoped to the business.
 * `amountField` is `prisma.customerReceipt.fields.amount` (the "advance
 * left" comparison is column to column).
 */
export function receiptListWhere(
  businessId: string,
  f: ReceiptListFilters,
  amountField: Prisma.FieldRef<'CustomerReceipt', 'Decimal'>,
): Prisma.CustomerReceiptWhereInput {
  return {
    businessId,
    ...(f.customerId && { customerId: f.customerId }),
    ...(f.method && { method: f.method }),
    ...receivedOnRange(f.from, f.to),
    ...statusWhere(f, amountField),
  };
}

/**
 * UI-4c "How customers paid": the same receipts, only those that stand (a
 * voided receipt took no money). A "voided only" filter has no mix: it
 * matches nothing, still inside the business.
 */
export function receiptMixWhere(
  businessId: string,
  f: ReceiptListFilters,
  where: Prisma.CustomerReceiptWhereInput,
): Prisma.CustomerReceiptWhereInput {
  const voidedOnly = !f.advance && f.status === 'voided';
  return voidedOnly
    ? { businessId, id: { in: [] } }
    : { ...where, voidedAt: null };
}

/** UI-4c: the receipts’ method mix, grouped by currency, biggest amount first within each. */
export function receiptMethodMix(
  groups: ReadonlyArray<{
    method: string;
    currency: string;
    _sum?: { amount?: Prisma.Decimal | null } | null;
    _count?: { _all?: number } | true | null;
  }>,
): CustomerReceiptMethodTotalDto[] {
  return groups
    .map((g) => ({
      method: g.method as CustomerReceiptMethodTotalDto['method'],
      currency: g.currency,
      count:
        typeof g._count === 'object' && g._count ? (g._count._all ?? 0) : 0,
      amount: dec(g._sum?.amount ?? 0),
    }))
    .filter((g) => g.count > 0)
    .sort(
      (a, b) =>
        a.currency.localeCompare(b.currency) ||
        b.amount.cmp(a.amount) ||
        a.method.localeCompare(b.method),
    )
    .map((g) => ({ ...g, amount: g.amount.toFixed(2) }));
}
