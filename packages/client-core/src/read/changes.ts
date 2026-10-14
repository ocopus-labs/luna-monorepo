import { ApiError, unwrap, type Schema } from '@ocopus/contract';
import { compareChangeCursors } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';

/**
 * `GET /business/:businessId/pos/changes?since=<cursor>` (OFF-02a,
 * offline-write-brief §5.4): one page of committed POS changes. The
 * reconcile loop that applies them to the read cache is OFF-02c; this is the
 * typed read and its two outcomes.
 */
export type ChangeFeedPage = Schema<'ChangeFeedResponseDto'>;
export type ChangeFeedEntry = Schema<'ChangeFeedEntryDto'>;

export type ChangeFeedResult =
  | { readonly kind: 'page'; readonly page: ChangeFeedPage }
  /**
   * 410 `CHANGES_CURSOR_EXPIRED`: read `sync-state` first and keep its
   * `changes.cursor`, then refetch every family, then continue from that
   * cursor (taking it after the refetch could lose changes made meanwhile).
   */
  | { readonly kind: 'expired' };

export async function fetchChanges(
  client: PolicyClient,
  businessId: string,
  since: string,
  limit?: number,
): Promise<ChangeFeedResult> {
  try {
    const page = await unwrap(
      client.api.GET('/api/v1/business/{businessId}/pos/changes', {
        params: { path: { businessId }, query: { since, ...(limit ? { limit } : {}) } },
      }),
    );
    return { kind: 'page', page };
  } catch (err) {
    if (err instanceof ApiError && (err.status === 410 || err.code === 'CHANGES_CURSOR_EXPIRED')) {
      return { kind: 'expired' };
    }
    throw err;
  }
}

/**
 * Read pages until `more` is false (a device back from hours offline: one
 * read per 500 changes). Stops at `maxPages` so a runaway feed can't spin.
 */
export async function drainChanges(
  client: PolicyClient,
  businessId: string,
  since: string,
  maxPages = 50,
): Promise<
  | { readonly kind: 'done'; readonly cursor: string; readonly changes: ChangeFeedEntry[]; readonly more: boolean }
  | { readonly kind: 'expired' }
> {
  const changes: ChangeFeedEntry[] = [];
  let cursor = since;
  for (let i = 0; i < maxPages; i++) {
    const res = await fetchChanges(client, businessId, cursor);
    if (res.kind === 'expired') return res;
    changes.push(...res.page.changes);
    cursor = res.page.cursor;
    if (!res.page.more) return { kind: 'done', cursor, changes, more: false };
  }
  return { kind: 'done', cursor, changes, more: true };
}

/** True when a stored cursor is still served (`sync-state.changes.minCursor`). */
export function changeCursorUsable(stored: string | null | undefined, minCursor: string): boolean {
  return !!stored && compareChangeCursors(stored, minCursor) >= 0;
}
