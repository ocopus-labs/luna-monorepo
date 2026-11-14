import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/**
 * What a remote approval request (BE-NAT-01) is for, as stored and as the
 * approver reads it: a discount, or (CQ-11) an order action bound to its
 * order, line and units. Pure helpers for `RemoteApprovalService`.
 */

type RequestRow = Prisma.ManagerApprovalRequestGetPayload<object>;

/** What a request is for, as stored. */
export interface RequestColumns {
  discountType: string;
  discountValue: number;
  itemId: string | null;
  approvedQuantity: number | null;
  subtotal: number | null;
  maxAmount: number | null;
}

/**
 * The audit details of a request (ids, enums and the discount; never a
 * name): a discount names its type and value, an order action (CQ-11) its
 * action, line and units.
 */
export function requestAuditDetails(
  row: Pick<
    RequestRow,
    'action' | 'discountType' | 'discountValue' | 'orderId'
  > & {
    itemId?: string | null;
    approvedQuantity?: number | null;
  },
): Record<string, unknown> {
  const terms =
    row.action === 'discount'
      ? {
          discountType: row.discountType,
          discountValue: Number(row.discountValue),
        }
      : {
          ...(row.itemId && { itemId: row.itemId }),
          ...(row.approvedQuantity && { quantity: row.approvedQuantity }),
        };
  return {
    action: row.action,
    ...terms,
    ...(row.orderId && { orderId: row.orderId }),
  };
}

export function assertPercentage(value: number): void {
  if (value > 100) {
    throw new BadRequestException('A percentage discount is at most 100%.');
  }
}

/**
 * The approver must see what a discount takes off: a percentage needs a
 * subtotal, and a fixed amount can't be more than it.
 */
export function assertDiscountFits(
  discount: { type: 'percentage' | 'fixed'; value: number },
  subtotal: number | null,
): void {
  if (subtotal === null) {
    if (discount.type !== 'percentage') return;
    throw new BadRequestException(
      'Send the cart subtotal with a percentage request, so the approver sees what it takes off.',
    );
  }
  if (discount.type === 'fixed' && discount.value > subtotal) {
    throw new BadRequestException('The discount is more than the subtotal.');
  }
}

/** A line of the order's items JSON, by id. */
function lineOf(
  items: unknown,
  itemId: string | null,
): { name?: unknown; quantity?: unknown } | undefined {
  if (!itemId || !Array.isArray(items)) return undefined;
  return (items as Array<{ id?: unknown } | null>).find(
    (i) => i?.id === itemId,
  ) as { name?: unknown; quantity?: unknown } | undefined;
}

/** CQ-11: the line a pending void request names, for the approver. */
export function pendingItem(
  r: Pick<RequestRow, 'itemId' | 'approvedQuantity'>,
  items: unknown,
) {
  if (!r.itemId) return null;
  const line = lineOf(items, r.itemId);
  const lineQuantity = Number(line?.quantity);
  return {
    id: r.itemId,
    name: typeof line?.name === 'string' ? line.name : null,
    quantity: r.approvedQuantity,
    lineQuantity: line && Number.isFinite(lineQuantity) ? lineQuantity : null,
  };
}
