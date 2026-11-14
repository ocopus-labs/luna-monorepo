import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CreateRemoteApprovalDto } from './dto';
import { assertApprovableLine } from './manager-approval.service';
import {
  NO_DISCOUNT,
  discountAmountOn,
  voidApprovalColumns,
} from './manager-approval.tokens';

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

type AuditedRequest = Pick<
  RequestRow,
  'action' | 'discountType' | 'discountValue' | 'orderId'
> & {
  itemId?: string | null;
  approvedQuantity?: number | null;
};

/** A discount's audit terms: its type and value. */
const discountAuditTerms = (row: AuditedRequest) => ({
  discountType: row.discountType,
  discountValue: Number(row.discountValue),
});

/** An order action's audit terms: its line and units, when it names them. */
const actionAuditTerms = (row: AuditedRequest) => ({
  ...(row.itemId && { itemId: row.itemId }),
  ...(row.approvedQuantity && { quantity: row.approvedQuantity }),
});

/**
 * The audit details of a request (ids, enums and the discount; never a
 * name): a discount names its type and value, an order action (CQ-11) its
 * action, line and units.
 */
export function requestAuditDetails(
  row: AuditedRequest,
): Record<string, unknown> {
  const terms =
    row.action === 'discount' ? discountAuditTerms(row) : actionAuditTerms(row);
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

/** Loads the request's order, open and in this business (else 404 / 409). */
export type OpenOrderLoader = (
  orderId: string,
) => Promise<{ pricing: unknown; items: unknown }>;

/** The bound order's server subtotal, else the till's quoted one. */
async function subtotalFor(
  dto: CreateRemoteApprovalDto,
  loadOrder: OpenOrderLoader,
): Promise<number | null> {
  if (!dto.orderId) return dto.subtotal ?? null;
  const order = await loadOrder(dto.orderId);
  const s = Number((order.pricing as { subtotal?: unknown } | null)?.subtotal);
  return Number.isFinite(s) ? s : null;
}

/**
 * The discount a request is for (BE-NAT-01). The subtotal the approver
 * decides on: the order's own (server) when the request is bound to one,
 * else the till's quoted cart subtotal. The cap computed from it travels
 * with the token, and the order routes refuse a discount worth more (the
 * cart can't grow after the approval).
 */
export async function discountColumns(
  dto: CreateRemoteApprovalDto,
  loadOrder: OpenOrderLoader,
): Promise<RequestColumns> {
  const discount = dto.discount;
  if (!discount) throw new BadRequestException('discount is required');
  if (discount.type === 'percentage') assertPercentage(discount.value);
  const subtotal = await subtotalFor(dto, loadOrder);
  assertDiscountFits(discount, subtotal);
  return {
    discountType: discount.type,
    discountValue: discount.value,
    itemId: null,
    approvedQuantity: null,
    subtotal,
    maxAmount:
      subtotal === null ? discount.value : discountAmountOn(discount, subtotal),
  };
}

/**
 * CQ-11: an order action (`void_after_kot`, `cancel_order`), bound like the
 * PIN path's: to the open order, and a void to a line on it and (CQ-8) the
 * units it takes off, fewer than the line holds. No discount, no amount.
 */
export async function actionColumns(
  action: 'void_after_kot' | 'cancel_order',
  dto: CreateRemoteApprovalDto,
  loadOrder: OpenOrderLoader,
): Promise<RequestColumns> {
  if (!dto.orderId) {
    throw new BadRequestException('orderId is required for this approval');
  }
  const order = await loadOrder(dto.orderId);
  if (dto.itemId) assertApprovableLine(order.items, dto);
  const columns =
    action === 'void_after_kot'
      ? voidApprovalColumns(dto.quantity)
      : { ...NO_DISCOUNT, approvedQuantity: null };
  return {
    ...columns,
    itemId: dto.itemId ?? null,
    subtotal: null,
    maxAmount: null,
  };
}
