/**
 * CQ-20 (A-30): how many edits separate a draft from what was saved, for
 * the "N unsaved changes" footer. A changed value is one edit; in a list,
 * each added, removed or changed row is one (five new add-ons are five
 * changes, not "1 unsaved change" for the whole options field). Rows with
 * an `id` are matched by it, so removing the first row is one edit, not a
 * shift of every row after it.
 */
export function countEdits(was: unknown, now: unknown): number {
  if (Object.is(was, now)) return 0;
  if (Array.isArray(was) && Array.isArray(now)) return countListEdits(was, now);
  if (isRecord(was) && isRecord(now)) return countRecordEdits(was, now);
  return sameJson(was, now) ? 0 : 1;
}

function countRecordEdits(was: Record<string, unknown>, now: Record<string, unknown>): number {
  let edits = 0;
  for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
    edits += countEdits(was[key], now[key]);
  }
  return edits;
}

function countListEdits(was: readonly unknown[], now: readonly unknown[]): number {
  const kept = (list: readonly unknown[]) => list.filter((row) => rowId(row) !== null);
  const fresh = (list: readonly unknown[]) => list.filter((row) => rowId(row) === null);
  return countKeyedEdits(kept(was), kept(now)) + countPositionalEdits(fresh(was), fresh(now));
}

/** Rows the server knows (`id`): matched by id, so a removal doesn't shift the rest. */
function countKeyedEdits(was: readonly unknown[], now: readonly unknown[]): number {
  const before = new Map(was.map((row) => [rowId(row)!, row]));
  let edits = 0;
  for (const row of now) {
    const id = rowId(row)!;
    edits += before.has(id) ? (countEdits(before.get(id), row) > 0 ? 1 : 0) : 1;
    before.delete(id);
  }
  return edits + before.size;
}

/** New rows (no id yet) and plain values: by position, one edit per row. */
function countPositionalEdits(was: readonly unknown[], now: readonly unknown[]): number {
  let edits = 0;
  for (let i = 0; i < Math.max(was.length, now.length); i += 1) {
    if (i >= was.length || i >= now.length) edits += 1;
    else edits += countEdits(was[i], now[i]) > 0 ? 1 : 0;
  }
  return edits;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const rowId = (row: unknown): string | null =>
  isRecord(row) && typeof row.id === 'string' && row.id ? row.id : null;

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
