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
  const key = (po: string, b: string) => `${po}\u0000${b}`;
  const moves = new Map(
    input.moves.map((r) => [key(r.purchase_order_id, r.to_business_id), r]),
  );
  return input.heads.map((h) => {
    const allocs = input.allocs
      .filter((a) => a.purchase_order_id === h.id)
      .sort(
        (a, b) =>
          a.sort_order - b.sort_order ||
          a.to_business_id.localeCompare(b.to_business_id),
      );
    const ids = [
      ...allocs.map((a) => a.to_business_id),
      ...input.moves
        .filter(
          (r) =>
            r.purchase_order_id === h.id &&
            !allocs.some((a) => a.to_business_id === r.to_business_id),
        )
        .map((r) => r.to_business_id),
    ];
    const totals = {
      allocated: 0,
      onTransfer: 0,
      dispatched: 0,
      short: 0,
    };
    const cells: Array<{ allocated: number; onTransfer: number }> = [];
    const branches = ids.map((b) => {
      const a = allocs.find((x) => x.to_business_id === b);
      const mv = moves.get(key(h.id, b));
      const allocated = m(a?.allocated ?? 0);
      const onTransfer = m(mv?.on_transfer ?? 0);
      const dispatched = m(mv?.dispatched ?? 0);
      const short = m(a?.short ?? 0);
      totals.allocated += allocated;
      totals.onTransfer += onTransfer;
      totals.dispatched += dispatched;
      totals.short += short;
      cells.push({ allocated, onTransfer });
      return {
        businessId: b,
        name: input.branchNames.get(b) ?? '',
        allocated: milliToQty(allocated),
        onTransfer: milliToQty(onTransfer),
        dispatched: milliToQty(dispatched),
        received: milliToQty(m(mv?.received ?? 0)),
        short: milliToQty(short),
      };
    });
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
      allocated: milliToQty(totals.allocated),
      onTransfer: milliToQty(totals.onTransfer),
      dispatched: milliToQty(totals.dispatched),
      short: milliToQty(totals.short),
      state: centralPoAllocationState(cells),
      branches,
      link: input.links.get(h.business_id) ?? null,
    };
  });
}
