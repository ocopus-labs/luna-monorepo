import type { BusinessId } from '@ocopus/domain';
import type { Prisma } from '@prisma/client';

/** A created-at window: `[gte, lt)`, open-ended when `lt` is missing. */
export interface CreatedWindow {
  gte: Date;
  lt?: Date;
}

/**
 * The filters a payment list and its export share: the business's live
 * rows, optionally one member's (own shift), a created-at window and one
 * method. The status filter is added by the caller (the list counts every
 * status over this base).
 */
export interface PaymentFilterSpec {
  businessId: BusinessId;
  processedBy?: string;
  createdAt?: CreatedWindow;
  method?: string;
}

/** The Prisma `where` of a payment filter spec (keys only when set). */
export function paymentFilterWhere(
  spec: PaymentFilterSpec,
): Prisma.PaymentWhereInput {
  return {
    businessId: spec.businessId,
    deletedAt: null,
    ...(spec.processedBy && { processedBy: spec.processedBy }),
    ...(spec.createdAt && { createdAt: spec.createdAt }),
    ...(spec.method && { method: spec.method }),
  };
}

/** The spec's `where` narrowed to one status, when one is asked for. */
export function withStatus(
  base: Prisma.PaymentWhereInput,
  status: string | undefined,
): Prisma.PaymentWhereInput {
  return status ? { ...base, status } : base;
}

/** A business-timezone range: `[start, end)`. */
export interface FinanceRange {
  start: Date;
  end: Date;
}

/** A finance range as a created-at window. */
export function rangeWindow(
  range: FinanceRange | null | undefined,
): CreatedWindow | undefined {
  return range ? { gte: range.start, lt: range.end } : undefined;
}
