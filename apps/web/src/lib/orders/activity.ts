import type { OrderAuditEntry, OrderView } from '@ocopus/client-core';
import {
  ITEM_STATUS_META,
  ORDER_ITEM_CANCEL_REASON_LABELS,
  statusLabel,
} from '@ocopus/domain/browser';
import { orderStatus } from './format';

/**
 * One activity sentence per server audit entry (ORD-FR-24). The actor is the
 * server's name (BE-ORD-04); a deleted user or an unknown id reads "Staff
 * member", never a raw id. Automatic moves by the kitchen read without an
 * actor.
 */
export interface ActivityLine {
  readonly actor: string | null;
  readonly text: string;
  readonly detail: string | null;
  readonly money: boolean;
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export function describeActivity(
  e: OrderAuditEntry,
  order: OrderView,
  currencyFmt: (n: unknown) => string,
): ActivityLine {
  const d = e.details;
  const by = e.actorKind;
  const actor =
    e.actorName ??
    (e.action.includes('auto_status')
      ? null
      : by === 'customer'
        ? 'Customer'
        : by === 'system'
          ? null
          : 'Staff member');
  const item = (id: unknown) =>
    order.lines.find((l) => l.id === id)?.name ??
    (typeof d.itemName === 'string' ? d.itemName : 'an item');
  const a = e.action.replace(/^order\./, '');
  const reason = typeof d.reason === 'string' ? d.reason : null;
  // The server names the approver (`approvedByName`, BE-ORD-04); an approval
  // given with a manager's PIN on an offline till says so (OFF-07).
  const approvedBy = (): string | null => {
    if (typeof d.approvedBy !== 'string' && typeof d.discountApprovedBy !== 'string') return null;
    const who = typeof d.approvedByName === 'string' ? d.approvedByName : 'a manager';
    return d.approval === 'offline_device_pin'
      ? `Approved by ${who} with their PIN on the till (offline)`
      : `Approved by ${who}`;
  };

  const withApprover = (first: string | null): string | null =>
    [first, approvedBy()].filter(Boolean).join(' · ') || null;

  if (a === 'create') {
    const approved = approvedBy();
    return {
      actor,
      text: by === 'customer' ? 'placed the order by QR' : 'created the order',
      detail: approved ? `Discount ${lower(approved)}` : null,
      money: false,
    };
  }
  if (a.startsWith('auto_status_')) {
    return {
      actor: null,
      text: `Moved to ${lower(orderStatus(a.slice('auto_status_'.length)).label)} by the kitchen`,
      detail: null,
      money: false,
    };
  }
  if (a.startsWith('status_')) {
    const to = a.slice('status_'.length);
    if (to === 'active') return { actor, text: 'accepted the order', detail: null, money: false };
    if (to === 'cancelled')
      return { actor, text: 'cancelled the order', detail: withApprover(reason), money: false };
    return {
      actor,
      text: `marked the order ${lower(orderStatus(to).label)}`,
      detail: null,
      money: false,
    };
  }
  switch (a) {
    case 'completed':
    case 'ready':
    case 'serving':
    case 'preparing':
      return {
        actor,
        text: `marked the order ${lower(orderStatus(a).label)}`,
        detail: null,
        money: false,
      };
    case 'cancelled':
      return { actor, text: 'cancelled the order', detail: withApprover(reason), money: false };
    case 'item_status_updated':
      return {
        actor,
        text: `marked ${item(d.itemId)} ${lower(statusLabel(ITEM_STATUS_META, String(d.newStatus ?? '')))}`,
        detail: null,
        money: false,
      };
    case 'items_added': {
      const names = Array.isArray(d.newItemNames)
        ? (d.newItemNames as string[]).join(', ')
        : `${d.itemsAdded ?? ''} items`;
      return {
        actor,
        text: `added ${names}`,
        detail: d.afterPayment ? 'After payment' : null,
        money: false,
      };
    }
    case 'item_quantity_updated':
      return {
        actor,
        text: `changed ${item(d.itemId)} to ${d.newQuantity}`,
        detail: null,
        money: false,
      };
    case 'item_removed':
      return { actor, text: `removed ${item(d.itemId)}`, detail: null, money: false };
    case 'item_cancelled':
      return {
        actor,
        text: `cancelled ${item(d.itemId)}`,
        detail: withApprover(reason ? (ORDER_ITEM_CANCEL_REASON_LABELS[reason] ?? reason) : null),
        money: false,
      };
    case 'discount_applied':
    case 'discount':
      return {
        actor,
        text: 'applied a discount',
        detail: approvedBy(),
        money: true,
      };
    case 'payment_received':
      return {
        actor,
        text: `recorded a payment${d.amount !== undefined ? ` of ${currencyFmt(d.amount)}` : ''}`,
        detail: null,
        money: true,
      };
    case 'gateway_guard_cleared':
      // ORD-FR-72: the audited manual clear, with its reason.
      return {
        actor,
        text: `cleared the ${d.gateway === 'stripe' ? 'Stripe' : 'Razorpay'} payment guard${d.amount !== undefined ? ` for ${currencyFmt(d.amount)}` : ''}`,
        detail: reason,
        money: true,
      };
    case 'refund_required':
      return {
        actor: null,
        text: `A refund of ${currencyFmt(d.refundDue)} is due`,
        detail: null,
        money: true,
      };
    case 'transferred':
      return {
        actor,
        text: `moved the order from ${String(d.fromTableNumber ?? 'a table')} to ${String(d.toTableNumber ?? 'another table')}`,
        detail: null,
        money: false,
      };
    case 'split':
    case 'split_out':
      return { actor, text: 'split items to another table', detail: null, money: false };
    case 'split_in':
      return { actor, text: 'created this order from a split', detail: null, money: false };
    case 'merge':
    case 'merged_in':
      return { actor, text: 'merged another order into this one', detail: null, money: false };
    case 'merged_out':
      return { actor, text: 'merged this order into another', detail: null, money: false };
    default:
      return {
        actor,
        text: lower(a.replace(/[._]/g, ' ')),
        detail: reason,
        money: /payment|refund/.test(a),
      };
  }
}
