import { Prisma } from '@prisma/client';
import {
  centralPoAllocationState,
  milliToQty,
  qtyToMilli,
} from '@ocopus/domain';
import type { HqCentralPoDto, HqOutletLinkDto } from './dto/hq-oversight.dto';

/**
 * RX-51 — the pure half of HQ's central PO list (HQ › Purchasing): the
 * newest warehouse POs split among branches, with each branch's allocated,
 * on-transfer, dispatched, received and short quantities, and where the
 * order's allocation stands. Rows come from the warehouses in the caller's
 * scope only (`hq-oversight.service.ts`). No I/O.
 */

type Num = Prisma.Decimal | string | number | null;
const m = (v: Num) => qtyToMilli(v == null ? 0 : v.toString());

export interface HqCentralPoHeadRow {
  business_id: string;
  id: string;
  order_number: string;
  status: string;
  order_date: Date;
  expected_date: Date | null;
  supplier_name: string | null;
  ordered: Num;
  received: Num;
}

export interface HqCentralPoAllocRow {
  business_id: string;
  purchase_order_id: string;
  to_business_id: string;
  allocated: Num;
  short: Num;
  sort_order: number;
}

export interface HqCentralPoMoveRow {
  business_id: string;
  purchase_order_id: string;
  to_business_id: string;
  on_transfer: Num;
  dispatched: Num;
  received: Num;
}

const dateKey = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export function aggregateHqCentralPos(input: {
  heads: readonly HqCentralPoHeadRow[];
  allocs: readonly HqCentralPoAllocRow[];
  moves: readonly HqCentralPoMoveRow[];
  warehouseNames: ReadonlyMap<string, string>;
  branchNames: ReadonlyMap<string, string>;
  links: ReadonlyMap<string, HqOutletLinkDto>;
}): HqCentralPoDto[] {
  const moves = new Map(
    input.moves.map((r) => [moveKey(r.purchase_order_id, r.to_business_id), r]),
  );
  return input.heads.map((h) => {
    const allocs = allocsOf(input.allocs, h.id);
    const ids = branchIds(allocs, input.moves, h.id);
    const figures = ids.map((b) =>
      branchFigures(
        b,
        allocs.find((x) => x.to_business_id === b),
        moves.get(moveKey(h.id, b)),
      ),
    );
    return {
      ...headView(h, input),
      ...totalsView(figures),
      state: centralPoAllocationState(
        figures.map((f) => ({
          allocated: f.allocated,
          onTransfer: f.onTransfer,
        })),
      ),
      branches: figures.map((f) => branchView(f, input.branchNames)),
      link: input.links.get(h.business_id) ?? null,
    };
  });
}

const moveKey = (po: string, b: string) => `${po}\u0000${b}`;

/** The order's allocation rows in listing order (sort order, then id). */
function allocsOf(
  rows: readonly HqCentralPoAllocRow[],
  poId: string,
): HqCentralPoAllocRow[] {
  return rows
    .filter((a) => a.purchase_order_id === poId)
    .sort(
      (a, b) =>
        a.sort_order - b.sort_order ||
        a.to_business_id.localeCompare(b.to_business_id),
    );
}

/** Allocated branches first, then those with only transfers. */
function branchIds(
  allocs: readonly HqCentralPoAllocRow[],
  moves: readonly HqCentralPoMoveRow[],
  poId: string,
): string[] {
  const allocated = new Set(allocs.map((a) => a.to_business_id));
  return [
    ...allocs.map((a) => a.to_business_id),
    ...moves
      .filter(
        (r) => r.purchase_order_id === poId && !allocated.has(r.to_business_id),
      )
      .map((r) => r.to_business_id),
  ];
}

/** One branch's figures on the order, in thousandths. */
interface BranchFigures {
  businessId: string;
  allocated: number;
  onTransfer: number;
  dispatched: number;
  received: number;
  short: number;
}

function branchFigures(
  businessId: string,
  a: HqCentralPoAllocRow | undefined,
  mv: HqCentralPoMoveRow | undefined,
): BranchFigures {
  return {
    businessId,
    allocated: m(a?.allocated ?? 0),
    onTransfer: m(mv?.on_transfer ?? 0),
    dispatched: m(mv?.dispatched ?? 0),
    received: m(mv?.received ?? 0),
    short: m(a?.short ?? 0),
  };
}

function branchView(
  f: BranchFigures,
  names: ReadonlyMap<string, string>,
): HqCentralPoDto['branches'][number] {
  return {
    businessId: f.businessId,
    name: names.get(f.businessId) ?? '',
    allocated: milliToQty(f.allocated),
    onTransfer: milliToQty(f.onTransfer),
    dispatched: milliToQty(f.dispatched),
    received: milliToQty(f.received),
    short: milliToQty(f.short),
  };
}

/** The order totals: every branch summed in integer thousandths. */
function totalsView(figures: readonly BranchFigures[]) {
  const sum = (k: 'allocated' | 'onTransfer' | 'dispatched' | 'short') =>
    milliToQty(figures.reduce((s, f) => s + f[k], 0));
  return {
    allocated: sum('allocated'),
    onTransfer: sum('onTransfer'),
    dispatched: sum('dispatched'),
    short: sum('short'),
  };
}

function headView(
  h: HqCentralPoHeadRow,
  input: { warehouseNames: ReadonlyMap<string, string> },
) {
  return {
    businessId: h.business_id,
    warehouseName: input.warehouseNames.get(h.business_id) ?? '',
    purchaseOrderId: h.id,
    orderNumber: h.order_number,
    status: h.status,
    orderDate: dateKey(h.order_date) ?? '',
    expectedDate: dateKey(h.expected_date),
    supplierName: h.supplier_name ?? null,
    ordered: milliToQty(m(h.ordered)),
    received: milliToQty(m(h.received)),
  };
}
