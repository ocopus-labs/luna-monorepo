import { createHash } from 'node:crypto';
import {
  ConflictException,
  HttpException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CENTRAL_PO_MAX_BRANCHES,
  milliToQty,
  qtyToMilli,
} from '@ocopus/domain';
import {
  centralPoFigures,
  planCell,
  type CoreAllocation,
  type CoreCell,
  type CoreLine,
  type CoreLineFigures,
  type CoreTransfer,
  type centralPoPlan,
} from './central-po-core';
import type {
  PoAllocationBranchDto,
  PoAllocationRunResultDto,
  PoAllocationViewDto,
} from './dto/central-po.dto';

/**
 * RX-51 central buying, the pure steps `CentralPoService` is made of: the
 * allocation request check, the edit's release and row building, a run's
 * per-branch results and the view's branch list. No I/O; the service keeps
 * every query, lock and transaction in the order it always had.
 */

export const PO_INCLUDE = {
  items: {
    orderBy: { sortOrder: 'asc' },
    include: { inventoryItem: { select: { baseUnit: true } } },
  },
  allocations: true,
  allocationTransfers: true,
} satisfies Prisma.PurchaseOrderInclude;
export type PoRow = Prisma.PurchaseOrderGetPayload<{
  include: typeof PO_INCLUDE;
}>;
export type PoItem = PoRow['items'][number];
export type PoLink = PoRow['allocationTransfers'][number];

export interface Partner {
  id: string;
  name: string;
  kind: string;
  document: string;
}

/** A transfer row as the view lists it. */
export interface TransferRow {
  id: string;
  toBusinessId: string;
  status: string;
  documentKind: string;
  challanNumber: string | null;
  invoiceNumber: string | null;
  createdAt: Date;
}

export type Plan = ReturnType<typeof centralPoPlan>;
export type PlannedLines = ReadonlyArray<{ itemId: string; qty: number }>;

/** The link row's `lines`: which PO line each transfer line carries. */
export interface LinkLine {
  lineNo: number;
  purchaseOrderItemId: string;
}

const isLinkLine = (l: unknown): l is LinkLine =>
  !!l &&
  typeof (l as LinkLine).lineNo === 'number' &&
  typeof (l as LinkLine).purchaseOrderItemId === 'string';

export const linkLines = (v: unknown): LinkLine[] =>
  Array.isArray(v) ? v.filter(isLinkLine) : [];

/** A stock transfer with its lines, as the order's link rows point at it. */
export interface LinkedTransfer {
  id: string;
  toBusinessId: string;
  status: string;
  lines: ReadonlyArray<{
    lineNo: number;
    qtyRequestedBase: Prisma.Decimal;
    qtySentBase: Prisma.Decimal | null;
    qtyReceivedBase: Prisma.Decimal;
  }>;
}

const milliOf = (v: Prisma.Decimal) => qtyToMilli(v.toString());

/** A linked transfer in core form: only the lines that carry a PO line. */
export function coreTransferOf(link: PoLink, t: LinkedTransfer): CoreTransfer {
  const map = new Map(
    linkLines(link.lines).map((l) => [l.lineNo, l.purchaseOrderItemId]),
  );
  return {
    transferId: t.id,
    toBusinessId: t.toBusinessId,
    status: t.status,
    runKey: link.runKey,
    lines: t.lines.flatMap((l) => {
      const itemId = map.get(l.lineNo);
      if (!itemId) return [];
      return [
        {
          itemId,
          requested: milliOf(l.qtyRequestedBase),
          sent: l.qtySentBase == null ? null : milliOf(l.qtySentBase),
          received: milliOf(l.qtyReceivedBase),
        },
      ];
    }),
  };
}

export function coreLines(po: PoRow): CoreLine[] {
  return po.items.map((i) => ({
    id: i.id,
    ordered: milliOf(i.qtyBase),
    received: milliOf(i.receivedBase),
    closed: !!i.closedAt,
    sortOrder: i.sortOrder,
  }));
}

export function coreAllocations(po: PoRow): CoreAllocation[] {
  return po.allocations.map((a) => ({
    itemId: a.purchaseOrderItemId,
    toBusinessId: a.toBusinessId,
    qty: milliOf(a.qtyBase),
    short: milliOf(a.shortBase),
    sortOrder: a.sortOrder,
  }));
}

/** The order's figures from its own rows and its linked transfers. */
export function poFigures(
  po: PoRow,
  core: readonly CoreTransfer[],
): CoreLineFigures[] {
  return centralPoFigures(coreLines(po), coreAllocations(po), core);
}

export const keyHash = (key: string) =>
  createHash('sha256').update(key).digest('hex').slice(0, 16);

/** An allocation's key: line and branch. */
export const allocKey = (itemId: string, branch: string) =>
  `${itemId}\u0000${branch}`;

export function busy() {
  return new ConflictException({
    code: 'PO_ALLOCATION_BUSY',
    message:
      'Transfers are being created from this order right now. Wait a moment and refresh.',
  });
}

const CLOSED_MESSAGES = {
  edit: 'This order is cancelled, so its allocation can’t change.',
  run: 'This order is cancelled; nothing can be sent from it.',
} as const;

/** 409 for a cancelled order (`row` null: it is gone under the lock). */
export function allocationClosed(
  row: { status: string } | null,
  attempt: keyof typeof CLOSED_MESSAGES,
) {
  return new ConflictException({
    code: 'PO_ALLOCATION_CLOSED',
    message: CLOSED_MESSAGES[attempt],
    details: { status: row?.status ?? null },
  });
}

/** The lease a fresh read shows is still this attempt's and unexpired. */
export function leaseStillOurs(
  fresh: {
    allocationLeaseKey: string | null;
    allocationLeaseUntil: Date | null;
  } | null,
  token: string,
): boolean {
  if (fresh?.allocationLeaseKey !== token) return false;
  return (
    !!fresh.allocationLeaseUntil && fresh.allocationLeaseUntil > new Date()
  );
}

/** Someone (a run or an edit) holds the order's lease right now. */
export function leaseHeld(po: PoRow, now: Date): boolean {
  return !!po.allocationLeaseUntil && po.allocationLeaseUntil > now;
}

export function baseUnitOf(
  item: { inventoryItem?: { baseUnit: string } | null } | undefined,
): string {
  return item?.inventoryItem?.baseUnit ?? 'pc';
}

// ── Edit: the request on its own ────────────────────────────────────

type InvalidReason = 'line' | 'duplicate' | 'qty' | 'branch';

const INVALID_MESSAGES: Record<InvalidReason, string> = {
  line: 'An allocation names a line that isn’t on this order.',
  duplicate: 'A branch is on the same line twice. Enter it once.',
  qty: 'Enter a quantity of zero or more.',
  branch: 'The warehouse can’t send stock to that branch.',
};

interface AllocationEntry {
  purchaseOrderItemId: string;
  businessId: string;
  qty: number | string;
}

/** One request entry being read: where it is, its key and quantity. */
interface ReadEntry {
  entry: AllocationEntry;
  index: number;
  key: string;
  qty: number;
}

function invalidAllocation(read: ReadEntry, reason: InvalidReason) {
  return new UnprocessableEntityException({
    code: 'PO_ALLOCATION_INVALID',
    message: INVALID_MESSAGES[reason],
    details: {
      index: read.index,
      purchaseOrderItemId: read.entry.purchaseOrderItemId,
      businessId: read.entry.businessId,
      reason,
    },
  });
}

export interface AllocationRequestContext {
  businessId: string;
  items: Map<string, PoItem>;
  /** Line × branch keys already on the order. */
  known: Set<string>;
  partnerIds: Set<string>;
}

export interface AllocationRequest {
  /** item\0branch → thousandths. */
  wanted: Map<string, number>;
  branchesInOrder: string[];
}

/** Checks the request's entries in order; the first bad one throws 422. */
class AllocationRequestReader {
  readonly wanted = new Map<string, number>();
  readonly branchesInOrder: string[] = [];
  private readonly perLine = new Map<string, number>();

  constructor(private readonly ctx: AllocationRequestContext) {}

  add(read: ReadEntry): void {
    const reason = this.refusal(read);
    if (reason) throw invalidAllocation(read, reason);
    const { entry, key, qty } = read;
    this.wanted.set(key, qty);
    const line = entry.purchaseOrderItemId;
    this.perLine.set(line, (this.perLine.get(line) ?? 0) + qty);
    if (qty > 0 && !this.branchesInOrder.includes(entry.businessId)) {
      this.branchesInOrder.push(entry.businessId);
    }
  }

  finish(): AllocationRequest {
    for (const [itemId, total] of this.perLine) {
      assertWithinOrdered(this.ctx.items.get(itemId), total);
    }
    if (this.branchesInOrder.length > CENTRAL_PO_MAX_BRANCHES) {
      throw new UnprocessableEntityException({
        code: 'PO_ALLOCATION_INVALID',
        message: `Split an order among up to ${CENTRAL_PO_MAX_BRANCHES} branches.`,
        details: { reason: 'too_many_branches' },
      });
    }
    return { wanted: this.wanted, branchesInOrder: this.branchesInOrder };
  }

  private refusal(read: ReadEntry): InvalidReason | null {
    const { entry } = read;
    if (!this.ctx.items.has(entry.purchaseOrderItemId)) return 'line';
    if (this.wanted.has(read.key)) return 'duplicate';
    if (read.qty < 0) return 'qty';
    if (entry.businessId === this.ctx.businessId) return 'branch';
    // A new branch must be a partner now; one already on the order that
    // stopped being one may stay (its run is refused) or be removed.
    if (this.newNonPartner(read)) return 'branch';
    return null;
  }

  private newNonPartner(read: ReadEntry): boolean {
    if (read.qty <= 0 || this.ctx.known.has(read.key)) return false;
    return !this.ctx.partnerIds.has(read.entry.businessId);
  }
}

/** 422 when the branches get more of a line than the order has. */
function assertWithinOrdered(item: PoItem, total: number): void {
  const ordered = qtyToMilli(item.qtyBase.toString());
  if (total <= ordered) return;
  throw new UnprocessableEntityException({
    code: 'PO_ALLOCATION_INVALID',
    message: `${item.description ?? 'A line'}: the branches get more than the order has (${milliToQty(ordered)}).`,
    details: { purchaseOrderItemId: item.id, reason: 'over_ordered' },
  });
}

/** The allocation request, checked on its own (422 on the first bad entry). */
export function readAllocationRequest(
  ctx: AllocationRequestContext,
  entries: readonly AllocationEntry[],
): AllocationRequest {
  const reader = new AllocationRequestReader(ctx);
  entries.forEach((entry, index) =>
    reader.add({
      entry,
      index,
      key: allocKey(entry.purchaseOrderItemId, entry.businessId),
      qty: qtyToMilli(entry.qty),
    }),
  );
  return reader.finish();
}

// ── Edit: against fresh figures ─────────────────────────────────────

/**
 * Branches whose pending transfers from this order must go: the new
 * allocation is below what they carry. Never below what already left
 * (409 `PO_ALLOCATION_BELOW_SENT`).
 */
export function releasedBranches(
  figures: readonly CoreLineFigures[],
  wanted: ReadonlyMap<string, number>,
  items: ReadonlyMap<string, PoItem>,
): Set<string> {
  const release = new Set<string>();
  for (const f of figures) {
    for (const [b, c] of f.cells) {
      const next = wanted.get(allocKey(f.line.id, b)) ?? 0;
      if (next < c.dispatched) {
        throw belowSent({ line: f.line.id, branch: b, cell: c }, items);
      }
      if (next < c.onTransfer) release.add(b);
    }
  }
  return release;
}

function belowSent(
  at: { line: string; branch: string; cell: CoreCell },
  items: ReadonlyMap<string, PoItem>,
) {
  const sent = milliToQty(at.cell.dispatched);
  return new ConflictException({
    code: 'PO_ALLOCATION_BELOW_SENT',
    message: `${items.get(at.line)?.description ?? 'A line'}: ${sent} already left for that branch, so its allocation can’t go below it.`,
    details: {
      purchaseOrderItemId: at.line,
      businessId: at.branch,
      sentBase: sent,
    },
  });
}

/** The released branches' transfers that haven't been dispatched yet. */
export function pendingTransfers(
  core: readonly CoreTransfer[],
  release: ReadonlySet<string>,
): CoreTransfer[] {
  return core.filter(
    (t) =>
      release.has(t.toBusinessId) &&
      (t.status === 'requested' || t.status === 'approved'),
  );
}

/**
 * The new allocation rows. An unchanged row keeps what a short receipt took
 * off it; listing order is the branch's place in the request.
 */
export function allocationRows(
  current: PoRow['allocations'],
  req: AllocationRequest,
  base: { businessId: string; purchaseOrderId: string; updatedBy: string },
) {
  const before = new Map(
    current.map((a) => [allocKey(a.purchaseOrderItemId, a.toBusinessId), a]),
  );
  return [...req.wanted.entries()]
    .filter(([, qty]) => qty > 0)
    .map(([k, qty]) => {
      const [itemId, b] = k.split('\u0000');
      const was = before.get(k);
      const keepShort =
        was && qtyToMilli(was.qtyBase.toString()) === qty
          ? was.shortBase
          : new Prisma.Decimal(0);
      return {
        businessId: base.businessId,
        purchaseOrderId: base.purchaseOrderId,
        purchaseOrderItemId: itemId,
        toBusinessId: b,
        qtyBase: milliToQty(qty),
        shortBase: keepShort,
        sortOrder: req.branchesInOrder.indexOf(b),
        updatedBy: base.updatedBy,
      };
    });
}

// ── Create transfers ────────────────────────────────────────────────

/** The figures with only the branches the warehouse can still send to. */
export function liveFigures(
  figures: readonly CoreLineFigures[],
  live: { has(branch: string): boolean },
): CoreLineFigures[] {
  return figures.map((f) => ({
    ...f,
    cells: new Map([...f.cells].filter(([b]) => live.has(b))),
  }));
}

/** Allocated branches no longer partners that would get goods now. */
export function goneBranches(
  order: readonly string[],
  figures: readonly CoreLineFigures[],
  names: ReadonlyMap<string, string>,
): string[] {
  const owed = (b: string) =>
    figures.some((f) => (f.cells.get(b)?.want ?? 0) > 0 && f.available > 0);
  return order.filter((b) => !names.has(b) && owed(b));
}

/** The transfer lines for one branch's planned quantities. */
export function transferLinesFor(
  planned: PlannedLines,
  items: ReadonlyMap<string, PoItem>,
) {
  return planned.map((p) => {
    const item = items.get(p.itemId);
    const qty = Number(milliToQty(p.qty));
    if (!item.catalogItemId)
      return { inventoryItemId: item.inventoryItemId, qty };
    return {
      catalogItemId: item.catalogItemId,
      ...(item.variantId ? { variantId: item.variantId } : {}),
      qty,
    };
  });
}

/** Every transfer line still moves the stock item the order received into. */
export function assertSameStockItems(
  made: ReadonlyArray<{ fromItemId: string }>,
  planned: PlannedLines,
  items: ReadonlyMap<string, PoItem>,
): void {
  made.forEach((m, i) => {
    const item = items.get(planned[i].itemId);
    if (m.fromItemId === item.inventoryItemId) return;
    throw new ConflictException({
      code: 'PO_ALLOCATION_STOCK_LINK_CHANGED',
      message: `${item.description ?? 'A line'} is now linked to another stock item at the warehouse than the one this order received into. Fix the product’s stock link, then try again.`,
      details: { purchaseOrderItemId: item.id },
    });
  });
}

export function sameStockItemTwice(planned: PlannedLines) {
  return new ConflictException({
    code: 'PO_ALLOCATION_STOCK_LINK_CHANGED',
    message:
      'Two lines of this order now move the same stock item at the warehouse. Fix the products’ stock links, then try again.',
    details: { purchaseOrderItemId: planned[0]?.itemId ?? null },
  });
}

/**
 * Some planned line goes past what is available on it (fresh) or what the
 * branch still wants.
 */
export function exceedsFigures(
  figures: readonly CoreLineFigures[],
  branch: string,
  planned: PlannedLines,
): boolean {
  return planned.some((p) => {
    const f = figures.find((x) => x.line.id === p.itemId);
    if (!f) return true;
    const want = f.cells.get(branch)?.want ?? 0;
    return p.qty > f.available || p.qty > want;
  });
}

/** The branch a run result is about. */
export interface RunTarget {
  branch: string;
  name: string;
}

export function replayedResult(
  target: RunTarget,
  prior: PoLink,
): PoAllocationRunResultDto {
  return {
    businessId: target.branch,
    name: target.name,
    status: 'replayed',
    transferId: prior.transferId,
    lines: linkLines(prior.lines).length,
    code: null,
    message: null,
  };
}

export function partnerGoneResult(target: RunTarget): PoAllocationRunResultDto {
  return {
    businessId: target.branch,
    name: '',
    status: 'failed',
    transferId: null,
    lines: 0,
    code: 'TRANSFER_PARTNER_NOT_FOUND',
    message: 'The warehouse can’t send stock to this branch any more.',
  };
}

type HttpBody = { code?: string; message?: string | string[] } | string;

const bodyMessage = (body: HttpBody): string | null => {
  if (typeof body !== 'object') return body;
  if (Array.isArray(body.message)) return body.message.join(' ');
  return body.message ?? null;
};

/** A branch the transfer service refused: reported with its code. */
export function refusedResult(
  target: RunTarget,
  err: HttpException,
): PoAllocationRunResultDto {
  const body = err.getResponse() as HttpBody;
  return {
    businessId: target.branch,
    name: target.name,
    status: 'failed',
    transferId: null,
    lines: 0,
    code: typeof body === 'object' ? (body.code ?? null) : null,
    message: bodyMessage(body),
  };
}

export const resultIds = (
  results: readonly PoAllocationRunResultDto[],
  status: PoAllocationRunResultDto['status'],
  pick: (r: PoAllocationRunResultDto) => string | null,
) => results.filter((r) => r.status === status).map(pick);

// ── View ────────────────────────────────────────────────────────────

/** Partners in listing order, then allocated branches no longer partners. */
export function branchList(
  partners: readonly Partner[],
  order: readonly string[],
  live: ReadonlySet<string>,
): PoAllocationBranchDto[] {
  const rank = new Map(order.map((b, i) => [b, i]));
  const branches: PoAllocationBranchDto[] = partners
    .map((p, i) => ({
      businessId: p.id,
      name: p.name,
      kind:
        p.kind === 'warehouse' ? ('warehouse' as const) : ('store' as const),
      document:
        p.document === 'invoice' ? ('invoice' as const) : ('challan' as const),
      order: rank.get(p.id) ?? order.length + i,
      available: true,
    }))
    .sort((a, b) => a.order - b.order);
  // A branch on the allocation that is no longer a partner stays listed.
  for (const b of order) {
    if (live.has(b)) continue;
    branches.push({
      businessId: b,
      name: '',
      kind: 'store',
      document: 'challan',
      order: rank.get(b) ?? 0,
      available: false,
    });
  }
  return branches;
}

export function transferViews(
  rows: readonly TransferRow[],
): PoAllocationViewDto['transfers'] {
  return rows.map((t) => ({
    transferId: t.id,
    businessId: t.toBusinessId,
    status: t.status,
    documentKind: t.documentKind,
    documentNumber: t.invoiceNumber ?? t.challanNumber ?? null,
    createdAt: t.createdAt.toISOString(),
  }));
}

/** One line's figures as the view shows them. */
export function lineView(
  f: CoreLineFigures,
  plan: Plan,
  item: PoItem | undefined,
): PoAllocationViewDto['lines'][number] {
  return {
    purchaseOrderItemId: f.line.id,
    description: item?.description ?? '',
    baseUnit: baseUnitOf(item),
    ordered: milliToQty(f.line.ordered),
    received: milliToQty(f.line.received),
    available: milliToQty(f.available),
    allocated: milliToQty(f.allocated),
    closed: f.line.closed,
    closedShort: !!item?.closedShort,
    cells: [...f.cells.entries()].map(([b, c]) => ({
      businessId: b,
      allocated: milliToQty(c.allocated),
      short: milliToQty(c.short),
      onTransfer: milliToQty(c.onTransfer),
      dispatched: milliToQty(c.dispatched),
      want: milliToQty(c.want),
      sendNow: milliToQty(planCell(plan, f.line.id, b)),
    })),
  };
}
