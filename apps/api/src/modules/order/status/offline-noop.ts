// CH-9: OrderService.offlineStatusIsNoop (OFF-03a, offline-write-brief
// §3.2 `order.status`, §4.6), unchanged.
import { OFFLINE_ORDER_STATUS_RANK } from '@ocopus/domain';

const FINAL_STATUSES: ReadonlySet<string> = new Set(['completed', 'cancelled']);

/** A rank lower than the current one, never a final status requested. */
function rankedBelow(current: string, requested: string): boolean {
  const cur = OFFLINE_ORDER_STATUS_RANK[current];
  const req = OFFLINE_ORDER_STATUS_RANK[requested];
  if (cur === undefined || req === undefined) return false;
  return !FINAL_STATUSES.has(requested) && req < cur;
}

/**
 * A replayed status change is monotonic. The server already at that
 * status, or past it (`completed`/`cancelled` win over any progress
 * status), is a no-op. A cancel of a completed order is not a no-op: it is
 * refused normally.
 */
export function offlineStatusIsNoop(
  current: string,
  requested: string,
): boolean {
  if (current === requested) return true;
  if (FINAL_STATUSES.has(current)) return !FINAL_STATUSES.has(requested);
  return rankedBelow(current, requested);
}
