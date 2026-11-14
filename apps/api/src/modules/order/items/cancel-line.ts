// CH-8: a void's online rules and the line it cancels: the order still takes
// voids → the line → the paid-order rule → the void approval (QA P1-7) →
// the line marked cancelled → the discount share → the re-price → the trail.
import { BadRequestException, ConflictException } from '@nestjs/common';
import { priceOrder, pricingPromotionRules } from '@ocopus/domain';
import type { OrderAuditEntry, OrderItem, OrderPricing } from '../interfaces';
import type {
  CancelItemInput,
  CancelStep,
  LockedOrder,
  OrderItemsDeps,
  Tx,
} from '../interfaces/order-items.interface';
import { partOfVoid, splitForVoid } from './cancel-part';
import { findLine, liveLines } from './item-common';
import { KITCHEN_OPEN_STATUSES } from './item-transitions';

/** The order's lines may still be voided (open, not invoiced, not recalled). */
function assertVoidableOrder(
  existing: LockedOrder,
  deps: Pick<OrderItemsDeps, 'assertInvoiceNotIssued'>,
): void {
  if (!KITCHEN_OPEN_STATUSES.includes(existing.status)) {
    throw new BadRequestException(
      `Cannot cancel items on an order with status '${existing.status}'`,
    );
  }
  deps.assertInvoiceNotIssued(existing);
  if ((existing.timestamps as { recalledAt?: unknown } | null)?.recalledAt) {
    throw new ConflictException({
      code: 'ORDER_RECALL_NOT_ALLOWED',
      message:
        'This order was recalled after it was completed, so its items stay. Complete it again.',
      details: { status: existing.status },
    });
  }
}

function assertVoidableLine(item: OrderItem): void {
  if (item.status === 'cancelled') {
    throw new BadRequestException('Item is already cancelled');
  }
  if (item.status === 'served') {
    throw new BadRequestException('Cannot cancel a served item');
  }
}

/** The line being voided, on the order read under its lock. */
interface VoidTarget {
  input: CancelItemInput;
  existing: LockedOrder;
  item: OrderItem;
}

/**
 * QA P1-7: a void after the KOT needs MANAGER+ or their approval, online as
 * offline (offline replays were judged before). A command captured online
 * and sent through sync follows the online rule with no token: MANAGER+ or
 * a line the kitchen doesn't have passes, anything else is refused.
 * CH-FX2: its `offline.approver` is never taken as the approval: the sync
 * layer verifies a device-PIN approval only against an offline grant
 * (`SyncService.resolveAuthority`), so on an online command it would be
 * unchecked (and was audited as `manager_pin`).
 */
async function voidApproval(
  tx: Tx,
  target: VoidTarget,
  deps: OrderItemsDeps,
  quantity: number | undefined,
): Promise<string | null> {
  const { input, existing, item } = target;
  const { offline, actor } = input;
  if (offline && !offline.online) return null;
  return deps.requireOrderActionApproval(tx, {
    businessId: actor.businessId,
    orderId: input.orderId,
    staffId: actor.userId,
    actor: actor.member,
    action: 'void',
    sentToKitchen: deps.lineSentToKitchen(existing, item),
    token: offline ? undefined : input.dto.managerApprovalToken,
    itemId: item.id,
    // CQ-8: a token for 1 of 4 naan voids exactly 1.
    ...(quantity !== undefined && { quantity }),
  });
}

/** The line cancelled; the kitchen had started it: what it used is waste (D3). */
function markCancelled(
  target: VoidTarget,
  now: string,
  deps: Pick<OrderItemsDeps, 'kitchenStarted'>,
): void {
  const { item, input } = target;
  if (deps.kitchenStarted(item)) item.cancelledAfterPrep = true;
  item.status = 'cancelled';
  item.cancellationReason = input.dto.reason;
  item.cancellationNote = input.dto.note;
  item.cancelledBy = input.actor.userId;
  item.cancelledAt = now;
}

/**
 * RX-20: a STAFF void can't leave the bill's discounts above the cap
 * (online; an offline replay was taken already).
 */
function assertDiscountShareKept(
  target: VoidTarget,
  lines: { before: OrderItem[]; after: OrderItem[] },
  deps: Pick<OrderItemsDeps, 'assertLineDiscountShareKept'>,
): void {
  const { offline } = target.input;
  if (offline && !offline.online) return;
  deps.assertLineDiscountShareKept(
    lines.before,
    lines.after,
    target.existing.pricing as unknown as OrderPricing,
    target.input.actor.member,
  );
}

/** Nothing left: a zero bill (no flat service charge on an empty order). */
function voidedPricing(
  existingPricing: OrderPricing,
  activeItems: OrderItem[],
  deps: Pick<OrderItemsDeps, 'repriceFrom'>,
): OrderPricing {
  if (activeItems.length > 0) {
    return deps.repriceFrom(existingPricing, activeItems);
  }
  return priceOrder({
    lines: [],
    // RX-21: the order keeps the schemes it was rung up under.
    promotions: pricingPromotionRules(existingPricing),
    tax: existingPricing.taxContext ?? { mode: 'flat' },
  });
}

/** The void on the order's trail, with whoever approved it. */
function voidTrailEntry(step: CancelStep): OrderAuditEntry {
  const { input, item } = step;
  const { offline, dto } = input;
  return {
    action: 'order.item_cancelled',
    performedBy: input.actor.userId,
    performedAt: step.now,
    details: {
      itemId: input.itemId,
      itemName: item.name,
      // CQ-8: how many were cancelled; a partial void names its new line.
      quantity: item.quantity,
      ...(step.partial && {
        cancelledItemId: item.id,
        keptQuantity: step.partial.keptQuantity,
      }),
      reason: dto.reason,
      note: dto.note,
      ...(step.afterPayment && { afterPayment: true }),
      // OFF-07: a manager's device-PIN approval the server accepted.
      ...(offline?.notes.voidApprovedBy !== undefined && {
        approvedBy: offline.notes.voidApprovedBy,
        approval: 'offline_device_pin',
      }),
      // QA P1-7: a manager's till-PIN approval, used here.
      ...(step.voidApprovedBy && {
        approvedBy: step.voidApprovedBy,
        approval: 'manager_pin',
      }),
    },
  };
}

/** The void judged, the line cancelled, the bill re-priced and on the trail. */
export async function cancelLine(
  tx: Tx,
  input: CancelItemInput,
  existing: LockedOrder,
  deps: OrderItemsDeps,
): Promise<CancelStep> {
  assertVoidableOrder(existing, deps);
  const before = existing.items as unknown as OrderItem[];
  const line = findLine(before, input.itemId);
  assertVoidableLine(line);
  const quantity = partOfVoid(line, input);
  const afterPayment = deps.assertCanEditSettledOrder(
    existing,
    input.actor.member,
  );
  const voidApprovedBy = await voidApproval(
    tx,
    { input, existing, item: line },
    deps,
    quantity,
  );

  const snapshot = before.map((i) => ({ ...i }));
  const { items, item, partial } = splitForVoid(before, line, input, quantity);
  const target = { input, existing, item };
  const now = new Date().toISOString();
  const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
  markCancelled(target, now, deps);
  const activeItems = liveLines(items);
  const existingPricing = existing.pricing as unknown as OrderPricing;
  assertDiscountShareKept(target, { before: snapshot, after: items }, deps);
  const pricing = voidedPricing(existingPricing, activeItems, deps);
  const step: CancelStep = {
    ...target,
    items,
    afterPayment,
    voidApprovedBy,
    now,
    auditTrail,
    activeItems,
    pricing,
    partial,
  };
  auditTrail.push(voidTrailEntry(step));
  return step;
}
