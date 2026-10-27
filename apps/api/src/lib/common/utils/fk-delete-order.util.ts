/**
 * The order to clear a set of tables in so no DELETE trips a foreign key
 * (QA TOOL-1: the retail demo purge printed ~20 FK errors once the UI had
 * added bills, purchase returns and journal rows, because it deleted in name
 * order and retried). Pure, so it is unit-tested; the caller reads the
 * constraints from `pg_constraint`.
 */
export interface ForeignKeyEdge {
  /** The table holding the FK column. */
  readonly child: string;
  /** The table it references. */
  readonly parent: string;
  /**
   * `pg_constraint.confdeltype`: `a` no action, `r` restrict, `c` cascade,
   * `n` set null, `d` set default. Only `a`/`r` block deleting the parent.
   */
  readonly onDelete: string;
}

const BLOCKING = new Set(['a', 'r']);

/**
 * Tables in delete order: every table before the tables its rows block. A
 * child outside the set (rows we never delete ourselves) blocks through the
 * tables whose cascade removes it, so those go first. Self-references are
 * ignored (one statement clears the table), and a cycle keeps the input
 * order for what is left: the caller still retries those.
 */
export function foreignKeyDeleteOrder(
  tables: readonly string[],
  edges: readonly ForeignKeyEdge[],
): string[] {
  const inSet = new Set(tables);
  // Which set tables a table's rows disappear with: itself when it is in the
  // set, else the set tables it cascades from (followed transitively).
  const cascadeParents = new Map<string, string[]>();
  for (const e of edges) {
    if (e.onDelete !== 'c' || e.child === e.parent) continue;
    const list = cascadeParents.get(e.child) ?? [];
    list.push(e.parent);
    cascadeParents.set(e.child, list);
  }
  const deletersOf = (table: string, seen = new Set<string>()): string[] => {
    if (inSet.has(table)) return [table];
    if (seen.has(table)) return [];
    seen.add(table);
    return (cascadeParents.get(table) ?? []).flatMap((p) =>
      deletersOf(p, seen),
    );
  };

  // before.get(p) = tables that must be cleared before p.
  const before = new Map<string, Set<string>>(
    tables.map((t) => [t, new Set()]),
  );
  for (const e of edges) {
    if (!BLOCKING.has(e.onDelete) || !inSet.has(e.parent)) continue;
    for (const d of deletersOf(e.child)) {
      if (d !== e.parent) before.get(e.parent)?.add(d);
    }
  }

  const order: string[] = [];
  const done = new Set<string>();
  let remaining = [...tables];
  while (remaining.length > 0) {
    const ready = remaining.filter((t) =>
      [...(before.get(t) ?? [])].every((b) => done.has(b)),
    );
    if (ready.length === 0) {
      // A cycle: keep the given order for the rest.
      order.push(...remaining);
      break;
    }
    for (const t of ready) {
      order.push(t);
      done.add(t);
    }
    remaining = remaining.filter((t) => !done.has(t));
  }
  return order;
}
