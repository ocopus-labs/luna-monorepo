/**
 * A stable, client-only key for an editable row (a new option has no id
 * yet), so reordering keeps focus on the moved row. It is never sent to the
 * API: request builders pick their fields explicitly.
 */
const keys = new WeakMap<object, string>();
let next = 0;

export function rowKey(row: object & { id?: string }): string {
  if (row.id) return row.id;
  let key = keys.get(row);
  if (!key) {
    key = `row-${++next}`;
    keys.set(row, key);
  }
  return key;
}
