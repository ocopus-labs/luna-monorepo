import {
  CENTRAL_PO_DISPATCHED_TRANSFER_STATES,
  centralPoAllocationState,
  splitAvailable,
  transferLineCarries,
  type CentralPoAllocationState,
} from '@ocopus/domain';

/**
 * RX-51 — the pure half of central buying: each warehouse PO line's figures
 * per branch, what "Create transfers" sends now, and what a short receipt
 * takes off. Integers in thousandths of the line's base unit (`@ocopus/domain`
 * `qtyToMilli`); the rules are in `central-purchasing.ts`. No I/O.
 */

export interface CoreLine {
  id: string;
  ordered: number;
  received: number;
  /** Fully received or closed short: no more goods will come. */
  closed: boolean;
  sortOrder: number;
}

export interface CoreAllocation {
  itemId: string;
  toBusinessId: string;
  qty: number;
  short: number;
  sortOrder: number;
}

export interface CoreTransferLine {
  itemId: string;
  requested: number;
  sent: number | null;
  received: number;
}

export interface CoreTransfer {
  transferId: string;
  toBusinessId: string;
  status: string;
  runKey: string;
  lines: readonly CoreTransferLine[];
}

export interface CoreCell {
  allocated: number;
  short: number;
  onTransfer: number;
  dispatched: number;
  received: number;
  want: number;
}

export interface CoreLineFigures {
  line: CoreLine;
  allocated: number;
  /** Received and not yet on a live transfer (≥ 0). */
  available: number;
  cells: Map<string, CoreCell>;
}

const emptyCell = (): CoreCell => ({
  allocated: 0,
  short: 0,
  onTransfer: 0,
  dispatched: 0,
  received: 0,
  want: 0,
});

/**
 * Branch listing order: each branch's lowest allocation `sortOrder`, then
 * its id (a branch that only has transfers comes last).
 */
export function branchOrder(
  allocations: readonly CoreAllocation[],
  transfers: readonly CoreTransfer[] = [],
): string[] {
  const order = new Map<string, number>();
  for (const a of allocations) keepLowest(order, a.toBusinessId, a.sortOrder);
  for (const t of transfers) {
    if (!order.has(t.toBusinessId)) {
      order.set(t.toBusinessId, Number.MAX_SAFE_INTEGER);
    }
  }
  return [...order.entries()]
    .sort((a, b) => a[1] - b[1] || compareIds(a[0], b[0]))
    .map(([id]) => id);
}

function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Keeps the lowest sort order seen per branch. */
function keepLowest(
  order: Map<string, number>,
  branch: string,
  sortOrder: number,
): void {
  const was = order.get(branch);
  if (was === undefined || sortOrder < was) order.set(branch, sortOrder);
}

const DISPATCHED_STATES =
  CENTRAL_PO_DISPATCHED_TRANSFER_STATES as readonly string[];

/** A line's per-branch cell, created on first touch (insertion order kept). */
function cellOf(cells: Map<string, CoreCell>, branch: string): CoreCell {
  let c = cells.get(branch);
  if (!c) {
    c = emptyCell();
    cells.set(branch, c);
  }
  return c;
}

function addAllocations(
  cells: Map<string, CoreCell>,
  lineId: string,
  allocations: readonly CoreAllocation[],
): void {
  for (const a of allocations) {
    if (a.itemId !== lineId) continue;
    const c = cellOf(cells, a.toBusinessId);
    c.allocated += a.qty;
    c.short += a.short;
  }
}

/** Adds one transfer's lines for this PO line; returns what they carry. */
function addTransfer(
  cells: Map<string, CoreCell>,
  lineId: string,
  t: CoreTransfer,
): number {
  let carried = 0;
  for (const l of t.lines) {
    if (l.itemId !== lineId) continue;
    const on = transferLineCarries(t.status, l.requested, l.sent);
    if (on === 0 && t.status === 'cancelled') continue;
    const c = cellOf(cells, t.toBusinessId);
    c.onTransfer += on;
    if (DISPATCHED_STATES.includes(t.status)) c.dispatched += l.sent ?? 0;
    c.received += l.received;
    carried += on;
  }
  return carried;
}

/** Sets each cell's want; returns the line's total allocated. */
function settleWants(cells: Map<string, CoreCell>): number {
  let allocated = 0;
  for (const c of cells.values()) {
    c.want = Math.max(0, c.allocated - c.onTransfer);
    allocated += c.allocated;
  }
  return allocated;
}

function lineFigures(
  line: CoreLine,
  allocations: readonly CoreAllocation[],
  transfers: readonly CoreTransfer[],
  excludeRunKey: string | undefined,
): CoreLineFigures {
  const cells = new Map<string, CoreCell>();
  addAllocations(cells, line.id, allocations);
  let carried = 0;
  for (const t of transfers) {
    if (excludeRunKey && t.runKey === excludeRunKey) continue;
    carried += addTransfer(cells, line.id, t);
  }
  const allocated = settleWants(cells);
  return {
    line,
    allocated,
    available: Math.max(0, line.received - carried),
    cells,
  };
}

/**
 * Every line's figures. `excludeRunKey`: transfers made by that run are left
 * out, so a retried run plans exactly what its first attempt planned.
 */
export function centralPoFigures(
  lines: readonly CoreLine[],
  allocations: readonly CoreAllocation[],
  transfers: readonly CoreTransfer[],
  opts: { excludeRunKey?: string } = {},
): CoreLineFigures[] {
  return [...lines]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((line) =>
      lineFigures(line, allocations, transfers, opts.excludeRunKey),
    );
}

/**
 * What each branch gets now, line by line: its want when enough is
 * received, else the short split (`splitAvailable`: pro rata, largest
 * remainder, ties to the earlier branch). Branches with nothing to send are
 * left out; lines in PO order.
 */
export function centralPoPlan(
  figures: readonly CoreLineFigures[],
  order: readonly string[],
): Map<string, Array<{ itemId: string; qty: number }>> {
  const rank = new Map(order.map((b, i) => [b, i]));
  const plan = new Map<string, Array<{ itemId: string; qty: number }>>();
  for (const f of figures) {
    const wants = [...f.cells.entries()].map(([key, c]) => ({
      key,
      want: c.want,
      order: rank.get(key) ?? Number.MAX_SAFE_INTEGER,
    }));
    const split = splitAvailable(f.available, wants);
    for (const b of order) {
      const qty = split.get(b) ?? 0;
      if (qty <= 0) continue;
      const list = plan.get(b) ?? [];
      list.push({ itemId: f.line.id, qty });
      plan.set(b, list);
    }
  }
  return plan;
}

/** The plan as a per-line × branch lookup (`sendNow`). */
export function planCell(
  plan: ReadonlyMap<string, ReadonlyArray<{ itemId: string; qty: number }>>,
  itemId: string,
  branch: string,
): number {
  return plan.get(branch)?.find((p) => p.itemId === itemId)?.qty ?? 0;
}

/** One allocation row a short receipt changes. */
export interface ShortSettlementRow {
  itemId: string;
  toBusinessId: string;
  qty: number;
  addShort: number;
}

/**
 * Short receipt: on a closed line with nothing left to send, each branch's
 * unmet want comes off its allocation (recorded as short). Figures must
 * include every live transfer. Returns the allocation rows to change.
 */
export function shortSettlement(
  figures: readonly CoreLineFigures[],
): ShortSettlementRow[] {
  const out: ShortSettlementRow[] = [];
  for (const f of figures) {
    if (lineSettlesShort(f)) out.push(...lineShortfalls(f));
  }
  return out;
}

/** A closed line with nothing left to send. */
function lineSettlesShort(f: CoreLineFigures): boolean {
  return f.line.closed && f.available <= 0;
}

function lineShortfalls(f: CoreLineFigures): ShortSettlementRow[] {
  const out: ShortSettlementRow[] = [];
  for (const [b, c] of f.cells) {
    if (c.want <= 0 || c.allocated <= 0) continue;
    out.push({
      itemId: f.line.id,
      toBusinessId: b,
      qty: c.allocated - c.want,
      addShort: c.want,
    });
  }
  return out;
}

/** Where the order's allocation stands. */
export function figuresState(
  figures: readonly CoreLineFigures[],
): CentralPoAllocationState {
  return centralPoAllocationState(
    figures.flatMap((f) =>
      [...f.cells.values()].map((c) => ({
        allocated: c.allocated,
        onTransfer: c.onTransfer,
      })),
    ),
  );
}
