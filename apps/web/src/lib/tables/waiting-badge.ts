import { m } from '@ocopus/i18n/messages';
import type { TableCallBadge } from '$lib/service-calls/state.svelte';

/**
 * CQ-12: a table with a QR order waiting for staff to accept. The order
 * doesn't seat the table until someone accepts it, so the table is still
 * free; without a mark the floor and the till said "Free · Start order"
 * while a guest sat there waiting. Shown with the call badge the tiles and
 * the plan already have (warning tone), from the count `GET …/tables`
 * returns (`awaitingApproval`): no extra request or poll.
 */
export function waitingOrderBadge(count: number): TableCallBadge | null {
  if (!(count > 0)) return null;
  return {
    icon: 'qr',
    text: count === 1 ? m.tables_waiting_badge_one() : m.tables_waiting_badge_many({ count }),
    tone: 'late',
    label: m.tables_waiting_label({ count }),
  };
}

/**
 * The one badge a table shows: a guest call nobody has taken (it carries a
 * live timer) first, then a waiting order, then a call someone is on.
 */
export function tableBadge(
  call: TableCallBadge | null | undefined,
  awaitingApproval: number,
): TableCallBadge | null {
  if (call && call.tone !== 'taken') return call;
  return waitingOrderBadge(awaitingApproval) ?? call ?? null;
}
