import type { OrderAuditEntry, OrderView } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { cancelReasonLabel, itemStatusLabel, orderStatusLabel } from '$lib/i18n/labels';

/**
 * One activity sentence per server audit entry (ORD-FR-24). The actor is the
 * server's name (BE-ORD-04); a deleted user or an unknown id reads "Staff
 * member", never a raw id. Automatic moves by the kitchen read without an
 * actor. `text` is the whole sentence, actor included (word order differs in
 * Hindi and Marathi); a system entry with no actor names "System".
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
        ? m.orders_activity_customer()
        : by === 'system'
          ? null
          : m.orders_activity_staff_member());
  const who = actor ?? m.orders_activity_system();
  const item = (id: unknown) =>
    order.lines.find((l) => l.id === id)?.name ??
    (typeof d.itemName === 'string' ? d.itemName : m.orders_activity_an_item());
  const a = e.action.replace(/^order\./, '');
  const reason = typeof d.reason === 'string' ? d.reason : null;
  // The server names the approver (`approvedByName`, BE-ORD-04); an approval
  // given with a manager's PIN on an offline till says so (OFF-07).
  const approver = (): string | null => {
    if (typeof d.approvedBy !== 'string' && typeof d.discountApprovedBy !== 'string') return null;
    return typeof d.approvedByName === 'string' ? d.approvedByName : m.orders_activity_a_manager();
  };
  const offlinePin = d.approval === 'offline_device_pin';
  const approvedBy = (): string | null => {
    const name = approver();
    if (name === null) return null;
    return offlinePin
      ? m.orders_activity_approved_offline({ who: name })
      : m.orders_activity_approved({ who: name });
  };

  const withApprover = (first: string | null): string | null =>
    [first, approvedBy()].filter(Boolean).join(' · ') || null;

  if (a === 'create') {
    const name = approver();
    return {
      actor,
      text:
        by === 'customer'
          ? m.orders_activity_placed_qr({ actor: who })
          : m.orders_activity_created({ actor: who }),
      detail:
        name === null
          ? null
          : offlinePin
            ? m.orders_activity_discount_approved_offline({ who: name })
            : m.orders_activity_discount_approved({ who: name }),
      money: false,
    };
  }
  if (a.startsWith('auto_status_')) {
    return {
      actor: null,
      text: m.orders_activity_kitchen_moved({
        status: lower(orderStatusLabel(a.slice('auto_status_'.length))),
      }),
      detail: null,
      money: false,
    };
  }
  if (a.startsWith('status_')) {
    const to = a.slice('status_'.length);
    if (to === 'active')
      return {
        actor,
        text: m.orders_activity_accepted({ actor: who }),
        detail: null,
        money: false,
      };
    if (to === 'cancelled')
      return {
        actor,
        text: m.orders_activity_cancelled({ actor: who }),
        detail: withApprover(reason),
        money: false,
      };
    return {
      actor,
      text: m.orders_activity_marked({ actor: who, status: lower(orderStatusLabel(to)) }),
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
        text: m.orders_activity_marked({ actor: who, status: lower(orderStatusLabel(a)) }),
        detail: null,
        money: false,
      };
    case 'cancelled':
      return {
        actor,
        text: m.orders_activity_cancelled({ actor: who }),
        detail: withApprover(reason),
        money: false,
      };
    case 'item_status_updated':
      return {
        actor,
        text: m.orders_activity_item_marked({
          actor: who,
          item: item(d.itemId),
          status: lower(itemStatusLabel(String(d.newStatus ?? ''))),
        }),
        detail: null,
        money: false,
      };
    case 'items_added': {
      const names = Array.isArray(d.newItemNames)
        ? (d.newItemNames as string[]).join(', ')
        : m.orders_activity_n_items({ count: String(d.itemsAdded ?? '') });
      return {
        actor,
        text: m.orders_activity_added({ actor: who, items: names }),
        detail: d.afterPayment ? m.orders_activity_after_payment() : null,
        money: false,
      };
    }
    case 'item_quantity_updated':
      return {
        actor,
        text: m.orders_activity_quantity({
          actor: who,
          item: item(d.itemId),
          quantity: String(d.newQuantity),
        }),
        // RE-4: lowering a line the kitchen has needs a manager; the server
        // records who (`approvedBy`), so the history says so.
        detail: approvedBy(),
        money: false,
      };
    case 'item_removed':
      return {
        actor,
        text: m.orders_activity_removed({ actor: who, item: item(d.itemId) }),
        detail: null,
        money: false,
      };
    case 'item_cancelled':
      return {
        actor,
        text: m.orders_activity_item_cancelled({ actor: who, item: cancelledItem(d, item) }),
        detail: withApprover(reason ? cancelReasonLabel(reason) : null),
        money: false,
      };
    case 'discount_applied':
    case 'discount':
      return {
        actor,
        text: m.orders_activity_discount({ actor: who }),
        detail: approvedBy(),
        money: true,
      };
    case 'payment_received':
      return {
        actor,
        text:
          d.amount !== undefined
            ? m.orders_activity_payment_amount({ actor: who, amount: currencyFmt(d.amount) })
            : m.orders_activity_payment({ actor: who }),
        detail: null,
        money: true,
      };
    case 'gateway_guard_cleared': {
      // ORD-FR-72: the audited manual clear, with its reason.
      const gateway = d.gateway === 'stripe' ? 'Stripe' : 'Razorpay';
      return {
        actor,
        text:
          d.amount !== undefined
            ? m.orders_activity_guard_cleared_amount({
                actor: who,
                gateway,
                amount: currencyFmt(d.amount),
              })
            : m.orders_activity_guard_cleared({ actor: who, gateway }),
        detail: reason,
        money: true,
      };
    }
    case 'refund_required':
      return {
        actor: null,
        text: m.orders_activity_refund_due({ amount: currencyFmt(d.refundDue) }),
        detail: null,
        money: true,
      };
    case 'transferred':
      return {
        actor,
        text: m.orders_activity_transferred({
          actor: who,
          from: String(d.fromTableNumber ?? m.orders_activity_a_table()),
          to: String(d.toTableNumber ?? m.orders_activity_another_table()),
        }),
        detail: null,
        money: false,
      };
    case 'split':
    case 'split_out':
      return {
        actor,
        text: m.orders_activity_split_out({ actor: who }),
        detail: null,
        money: false,
      };
    case 'split_in':
      return {
        actor,
        text: m.orders_activity_split_in({ actor: who }),
        detail: null,
        money: false,
      };
    case 'merge':
    case 'merged_in':
      return {
        actor,
        text: m.orders_activity_merged_in({ actor: who }),
        detail: null,
        money: false,
      };
    case 'merged_out':
      return {
        actor,
        text: m.orders_activity_merged_out({ actor: who }),
        detail: null,
        money: false,
      };
    default:
      return {
        actor,
        // An action this screen has no words for: its id, as before.
        text: `${who} ${lower(a.replace(/[._]/g, ' '))}`,
        detail: reason,
        money: /payment|refund/.test(a),
      };
  }
}

/** CQ-8: part of a line ("1 × Butter Naan"); a whole line by its name. */
function cancelledItem(d: Record<string, unknown>, item: (id: unknown) => string): string {
  return d.cancelledItemId ? `${String(d.quantity)} × ${item(d.itemId)}` : item(d.itemId);
}
