/**
 * The POS change feed (OFF-02a, offline-write-brief §5, BE-OFF-02).
 *
 * Every write to an order, table, floor area, the menu, a dish's stock state,
 * a settings section or a membership leaves one `change_log` row in the same
 * transaction. `GET /business/:businessId/pos/changes?since=<cursor>` pages
 * through them in commit-safe order, so a device back from hours offline
 * catches up with one read per {@link CHANGE_FEED_PAGE_LIMIT} rows instead of
 * refetching every family.
 */

/** What a change row is about. */
export const CHANGE_ENTITIES = [
  'order',
  'table',
  'floor',
  'menu',
  'stock',
  'settings',
  'member',
] as const;
export type ChangeEntity = (typeof CHANGE_ENTITIES)[number];

export const CHANGE_OPS = ['upsert', 'delete'] as const;
export type ChangeOp = (typeof CHANGE_OPS)[number];

/**
 * Entities whose current state rides along in the feed (`data`), projected
 * for a device store (`toPersistedOrder`, `toPersistedTable`). The others
 * carry a version only; the client refetches that family.
 */
export const CHANGE_FEED_INLINED_ENTITIES: readonly ChangeEntity[] = ['order', 'table', 'stock'];

/** Rows per `pos/changes` page (and the `limit` ceiling). */
export const CHANGE_FEED_PAGE_LIMIT = 500;

/**
 * How long change rows are kept. A cursor older than the oldest kept row is
 * answered `410 CHANGES_CURSOR_EXPIRED`, and the device refetches every family.
 */
export const CHANGE_LOG_RETENTION_DAYS = 7;

/**
 * How long the menu price book (`menu_revisions`) and the tax settings
 * history keep a superseded version (brief §4.1). The current version of a
 * business is always kept.
 */
export const PRICE_BOOK_RETENTION_DAYS = 30;

// ── Cursor ────────────────────────────────────────────────────────────────

/**
 * A feed position: the writing transaction's id (`xid8`) and the row id
 * inside it, both zero-padded so that **plain string comparison orders
 * cursors**. Clients treat it as opaque apart from comparing it with
 * `sync-state.changes.minCursor`.
 */
export interface ChangeCursorParts {
  /** Transaction id (`xid8`, 64-bit), decimal string. */
  readonly xid: string;
  /** `change_log.id` (bigint), decimal string; `0` = before the first row of `xid`. */
  readonly id: string;
}

const XID_WIDTH = 20;
const ID_WIDTH = 19;
const CURSOR_RE = /^(\d{20})\.(\d{19})$/;
/** Largest xid8 / bigint the cursor may carry. */
const MAX_XID = 18446744073709551615n;
const MAX_ID = 9223372036854775807n;

/** The cursor before every change. */
export const CHANGE_CURSOR_ZERO = `${'0'.repeat(XID_WIDTH)}.${'0'.repeat(ID_WIDTH)}`;

const digits = (value: string | number | bigint): bigint => {
  const n = typeof value === 'bigint' ? value : BigInt(value);
  if (n < 0n) throw new RangeError('cursor parts are non-negative');
  return n;
};

/** Build a cursor from a transaction id and a row id. */
export function encodeChangeCursor(
  xid: string | number | bigint,
  id: string | number | bigint = 0,
): string {
  const x = digits(xid);
  const i = digits(id);
  if (x > MAX_XID || i > MAX_ID) throw new RangeError('cursor part out of range');
  return `${x.toString().padStart(XID_WIDTH, '0')}.${i.toString().padStart(ID_WIDTH, '0')}`;
}

/** Parse a cursor; null when it isn't one. */
export function decodeChangeCursor(cursor: unknown): ChangeCursorParts | null {
  if (typeof cursor !== 'string') return null;
  const m = CURSOR_RE.exec(cursor);
  if (!m) return null;
  const x = BigInt(m[1]);
  const i = BigInt(m[2]);
  if (x > MAX_XID || i > MAX_ID) return null;
  return { xid: x.toString(), id: i.toString() };
}

/** -1, 0 or 1. Both arguments must be valid cursors. */
export function compareChangeCursors(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
