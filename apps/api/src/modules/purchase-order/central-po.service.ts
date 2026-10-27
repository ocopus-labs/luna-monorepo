import { createHash, randomUUID } from 'node:crypto';
import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CENTRAL_PO_MAX_BRANCHES,
  CENTRAL_PO_RUN_LEASE_MS,
  isWarehouse,
  milliToQty,
  qtyToMilli,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { TransferService, type InventoryActor } from 'src/modules/inventory';
import {
  branchOrder,
  centralPoFigures,
  centralPoPlan,
  figuresState,
  planCell,
  shortSettlement,
  type CoreAllocation,
  type CoreLine,
  type CoreLineFigures,
  type CoreTransfer,
} from './central-po-core';
import type {
  PoAllocationBranchDto,
  PoAllocationRunResultDto,
  PoAllocationViewDto,
  SetPoAllocationsDto,
} from './dto/central-po.dto';

type Tx = Prisma.TransactionClient;

const PO_INCLUDE = {
  items: {
    orderBy: { sortOrder: 'asc' },
    include: { inventoryItem: { select: { baseUnit: true } } },
  },
  allocations: true,
  allocationTransfers: true,
} satisfies Prisma.PurchaseOrderInclude;
type PoRow = Prisma.PurchaseOrderGetPayload<{ include: typeof PO_INCLUDE }>;

interface Partner {
  id: string;
  name: string;
  kind: string;
  document: string;
}

/** The link row's `lines`: which PO line each transfer line carries. */
interface LinkLine {
  lineNo: number;
  purchaseOrderItemId: string;
}

const linkLines = (v: unknown): LinkLine[] =>
  Array.isArray(v)
    ? v.filter(
        (l): l is LinkLine =>
          !!l &&
          typeof (l as LinkLine).lineNo === 'number' &&
          typeof (l as LinkLine).purchaseOrderItemId === 'string',
      )
    : [];

const keyHash = (key: string) =>
  createHash('sha256').update(key).digest('hex').slice(0, 16);

/**
 * RX-51 central buying at the warehouse (retail-erp-plan §6 M2 lane A, §8
 * Q4): a warehouse PO's lines split among branches, and the transfers made
 * from what is received.
 *
 * Tenant model: everything here is the warehouse's own rows (`business_id`
 * = the acting business): the PO, its allocation and link rows, and the
 * transfers, whose source is the warehouse. Branches are only ever the
 * warehouse's transfer partners (`TransferService.partnersOf`, the RX-09/23
 * entity rule, computed by the server), and each transfer is created by
 * `TransferService.create` as the source, so the destination's side is
 * written only when the branch receives it, in its own scope. The link row
 * is written inside the transfer's own transaction (`inTx`), so a transfer
 * never exists without it.
 *
 * Quantities are in each line's base unit. Rules (short receipt, editing
 * until dispatch) are in `@ocopus/domain` `central-purchasing.ts`; the math
 * in `central-po-core.ts`. One run at a time per order (a row lease); a
 * retried run (same key) plans exactly what its first attempt planned and
 * replays the transfers it already made.
 */
@Injectable()
export class CentralPoService {
  private readonly logger = new Logger(CentralPoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly transfers: TransferService,
  ) {}

  private async isWarehouseBusiness(businessId: string): Promise<boolean> {
    const biz = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { businessKind: true },
    });
    return isWarehouse(biz?.businessKind);
  }

  private async assertWarehouse(businessId: string): Promise<void> {
    if (!(await this.isWarehouseBusiness(businessId))) {
      throw new ConflictException({
        code: 'PO_ALLOCATION_NOT_WAREHOUSE',
        message:
          'Only a warehouse splits a purchase order among branches. A store orders for itself.',
      });
    }
  }

  private async load(
    db: Pick<Tx, 'purchaseOrder'>,
    businessId: string,
    id: string,
  ): Promise<PoRow> {
    const po = await db.purchaseOrder.findFirst({
      where: { id, businessId },
      include: PO_INCLUDE,
    });
    if (!po) throw new NotFoundException('Purchase order not found');
    return po;
  }

  /** The order's transfers (the warehouse is their source), in core form. */
  private async transfersOf(
    db: Pick<Tx, 'stockTransfer'>,
    businessId: string,
    po: Pick<PoRow, 'allocationTransfers'>,
  ) {
    const ids = po.allocationTransfers.map((l) => l.transferId);
    if (!ids.length) return { core: [] as CoreTransfer[], rows: [] };
    const rows = await db.stockTransfer.findMany({
      where: { businessId, id: { in: ids } },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
      orderBy: { createdAt: 'asc' },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const core: CoreTransfer[] = [];
    for (const link of po.allocationTransfers) {
      const t = byId.get(link.transferId);
      if (!t) continue;
      const map = new Map(
        linkLines(link.lines).map((l) => [l.lineNo, l.purchaseOrderItemId]),
      );
      core.push({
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
              requested: qtyToMilli(l.qtyRequestedBase.toString()),
              sent:
                l.qtySentBase == null
                  ? null
                  : qtyToMilli(l.qtySentBase.toString()),
              received: qtyToMilli(l.qtyReceivedBase.toString()),
            },
          ];
        }),
      });
    }
    return { core, rows };
  }

  private static coreLines(po: PoRow): CoreLine[] {
    return po.items.map((i) => ({
      id: i.id,
      ordered: qtyToMilli(i.qtyBase.toString()),
      received: qtyToMilli(i.receivedBase.toString()),
      closed: !!i.closedAt,
      sortOrder: i.sortOrder,
    }));
  }

  private static coreAllocations(po: PoRow): CoreAllocation[] {
    return po.allocations.map((a) => ({
      itemId: a.purchaseOrderItemId,
      toBusinessId: a.toBusinessId,
      qty: qtyToMilli(a.qtyBase.toString()),
      short: qtyToMilli(a.shortBase.toString()),
      sortOrder: a.sortOrder,
    }));
  }

  private static leaseHeld(po: PoRow, now: Date, key?: string): boolean {
    return (
      !!po.allocationLeaseUntil &&
      po.allocationLeaseUntil > now &&
      po.allocationLeaseKey !== key
    );
  }

  /**
   * Take the order's lease for one attempt (a run or an edit): free or
   * expired only, never shared, so one attempt's release can't free
   * another's. Returns the attempt's token; 409 `PO_ALLOCATION_BUSY` when
   * held.
   */
  private async acquireLease(
    businessId: string,
    id: string,
    key: string,
  ): Promise<string> {
    const token = `${keyHash(key)}:${randomUUID().slice(0, 12)}`;
    const now = new Date();
    const lease = await this.prisma.purchaseOrder.updateMany({
      where: {
        id,
        businessId,
        OR: [
          { allocationLeaseUntil: null },
          { allocationLeaseUntil: { lt: now } },
        ],
      },
      data: {
        allocationLeaseKey: token,
        allocationLeaseUntil: new Date(now.getTime() + CENTRAL_PO_RUN_LEASE_MS),
      },
    });
    if (lease.count !== 1) throw busy();
    return token;
  }

  private async releaseLease(businessId: string, id: string, token: string) {
    await this.prisma.purchaseOrder
      .updateMany({
        where: { id, businessId, allocationLeaseKey: token },
        data: { allocationLeaseKey: null, allocationLeaseUntil: null },
      })
      .catch((e: unknown) =>
        this.logger.warn(
          `PO ${id} allocation lease not released: ${(e as Error).message}`,
        ),
      );
  }

  /**
   * Inside a write's transaction: lock the order row and check this attempt
   * still holds the lease (it may have expired and been taken by another).
   */
  private static async assertLeaseInTx(
    tx: Tx,
    businessId: string,
    id: string,
    token: string,
  ): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "purchase_orders"
      WHERE "business_id" = ${businessId} AND "id" = ${id} FOR UPDATE`;
    const fresh = await tx.purchaseOrder.findFirst({
      where: { id, businessId },
      select: { allocationLeaseKey: true, allocationLeaseUntil: true },
    });
    if (
      fresh?.allocationLeaseKey !== token ||
      !fresh.allocationLeaseUntil ||
      fresh.allocationLeaseUntil <= new Date()
    ) {
      throw busy();
    }
  }

  // ── Read ───────────────────────────────────────────────────────────

  async view(businessId: string, id: string): Promise<PoAllocationViewDto> {
    const po = await this.load(this.prisma, businessId, id);
    if (!(await this.isWarehouseBusiness(businessId))) {
      return {
        purchaseOrderId: po.id,
        warehouse: false,
        editable: false,
        state: 'none',
        canCreateTransfers: false,
        branches: [],
        lines: [],
        transfers: [],
      };
    }
    const partners = await this.transfers.partnersOf(businessId);
    const { core, rows } = await this.transfersOf(this.prisma, businessId, po);
    return this.build(po, partners, core, rows, new Date());
  }

  private build(
    po: PoRow,
    partners: readonly Partner[],
    core: readonly CoreTransfer[],
    rows: ReadonlyArray<{
      id: string;
      toBusinessId: string;
      status: string;
      documentKind: string;
      challanNumber: string | null;
      invoiceNumber: string | null;
      createdAt: Date;
    }>,
    now: Date,
  ): PoAllocationViewDto {
    const allocations = CentralPoService.coreAllocations(po);
    const figures = centralPoFigures(
      CentralPoService.coreLines(po),
      allocations,
      core,
    );
    const order = branchOrder(allocations, core);
    const live = new Set(partners.map((p) => p.id));
    const plan = centralPoPlan(
      figures.map((f) => ({
        ...f,
        cells: new Map([...f.cells].filter(([b]) => live.has(b))),
      })),
      order,
    );
    const rank = new Map(order.map((b, i) => [b, i]));
    const branches: PoAllocationBranchDto[] = partners
      .map((p) => ({
        businessId: p.id,
        name: p.name,
        kind: p.kind === 'warehouse' ? 'warehouse' : 'store',
        document: p.document === 'invoice' ? 'invoice' : 'challan',
        order: rank.get(p.id) ?? order.length + partners.indexOf(p),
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
    const cancelled = po.status === 'cancelled';
    const leased = CentralPoService.leaseHeld(po, now);
    const description = new Map(
      po.items.map((i) => [i.id, { text: i.description ?? '', unit: i.unit }]),
    );
    const baseUnits = new Map(po.items.map((i) => [i.id, i]));
    return {
      purchaseOrderId: po.id,
      warehouse: true,
      editable: !cancelled && !leased,
      state: figuresState(figures),
      // Something to send, or a closed line's shortfall to settle.
      canCreateTransfers:
        !cancelled &&
        !leased &&
        (plan.size > 0 || shortSettlement(figures).length > 0),
      branches,
      lines: figures.map((f) => this.lineView(f, plan, description, baseUnits)),
      transfers: rows.map((t) => ({
        transferId: t.id,
        businessId: t.toBusinessId,
        status: t.status,
        documentKind: t.documentKind,
        documentNumber: t.invoiceNumber ?? t.challanNumber ?? null,
        createdAt: t.createdAt.toISOString(),
      })),
    };
  }

  private lineView(
    f: CoreLineFigures,
    plan: ReturnType<typeof centralPoPlan>,
    description: Map<string, { text: string; unit: string | null }>,
    items: Map<string, PoRow['items'][number]>,
  ) {
    const item = items.get(f.line.id);
    return {
      purchaseOrderItemId: f.line.id,
      description: description.get(f.line.id)?.text ?? '',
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

  // ── Edit ───────────────────────────────────────────────────────────

  /**
   * Replace the allocation. Never below what left the warehouse for a
   * branch (409 `PO_ALLOCATION_BELOW_SENT`); below what a branch's
   * not-yet-dispatched transfers from this order carry, those transfers are
   * cancelled first (the next run makes new ones).
   */
  async setAllocations(
    businessId: string,
    id: string,
    dto: SetPoAllocationsDto,
    actor: InventoryActor,
  ): Promise<PoAllocationViewDto> {
    await this.assertWarehouse(businessId);
    const po = await this.load(this.prisma, businessId, id);
    if (po.status === 'cancelled') {
      throw new ConflictException({
        code: 'PO_ALLOCATION_CLOSED',
        message: 'This order is cancelled, so its allocation can’t change.',
        details: { status: po.status },
      });
    }
    const now = new Date();
    if (CentralPoService.leaseHeld(po, now)) throw busy();
    const partners = await this.transfers.partnersOf(businessId);
    const partnerIds = new Set(partners.map((p) => p.id));
    const items = new Map(po.items.map((i) => [i.id, i]));

    // Validate the request on its own.
    const known = new Set(
      po.allocations.map(
        (a) => `${a.purchaseOrderItemId}\u0000${a.toBusinessId}`,
      ),
    );
    const seen = new Set<string>();
    const wanted = new Map<string, number>(); // item\0branch → milli
    const perLine = new Map<string, number>();
    const branchesInOrder: string[] = [];
    const branchSet = new Set<string>();
    dto.entries.forEach((e, index) => {
      const item = items.get(e.purchaseOrderItemId);
      if (!item) throw invalid(index, 'line', e);
      const k = `${e.purchaseOrderItemId}\u0000${e.businessId}`;
      if (seen.has(k)) throw invalid(index, 'duplicate', e);
      seen.add(k);
      const qty = qtyToMilli(e.qty);
      if (qty < 0) throw invalid(index, 'qty', e);
      if (e.businessId === businessId) throw invalid(index, 'branch', e);
      // A new branch must be a partner now; one already on the order that
      // stopped being one may stay (its run is refused) or be removed.
      if (qty > 0 && !known.has(k) && !partnerIds.has(e.businessId)) {
        throw invalid(index, 'branch', e);
      }
      wanted.set(k, qty);
      perLine.set(
        e.purchaseOrderItemId,
        (perLine.get(e.purchaseOrderItemId) ?? 0) + qty,
      );
      if (qty > 0 && !branchSet.has(e.businessId)) {
        branchSet.add(e.businessId);
        branchesInOrder.push(e.businessId);
      }
    });
    for (const [itemId, total] of perLine) {
      const ordered = qtyToMilli(items.get(itemId)!.qtyBase.toString());
      if (total > ordered) {
        throw new UnprocessableEntityException({
          code: 'PO_ALLOCATION_INVALID',
          message: `${items.get(itemId)!.description ?? 'A line'}: the branches get more than the order has (${milliToQty(ordered)}).`,
          details: { purchaseOrderItemId: itemId, reason: 'over_ordered' },
        });
      }
    }
    if (branchesInOrder.length > CENTRAL_PO_MAX_BRANCHES) {
      throw new UnprocessableEntityException({
        code: 'PO_ALLOCATION_INVALID',
        message: `Split an order among up to ${CENTRAL_PO_MAX_BRANCHES} branches.`,
        details: { reason: 'too_many_branches' },
      });
    }
    // Hold the order (no run meanwhile), then check against fresh figures.
    const token = await this.acquireLease(businessId, id, dto.idempotencyKey);
    try {
      await this.applyAllocations(businessId, id, dto, actor, token, {
        items,
        wanted,
        branchesInOrder,
      });
    } finally {
      await this.releaseLease(businessId, id, token);
    }
    return this.view(businessId, id);
  }

  private async applyAllocations(
    businessId: string,
    id: string,
    dto: SetPoAllocationsDto,
    actor: InventoryActor,
    token: string,
    req: {
      items: Map<string, PoRow['items'][number]>;
      wanted: Map<string, number>;
      branchesInOrder: string[];
    },
  ): Promise<void> {
    const { items, wanted, branchesInOrder } = req;
    const po = await this.load(this.prisma, businessId, id);
    const { core } = await this.transfersOf(this.prisma, businessId, po);
    const figures = centralPoFigures(
      CentralPoService.coreLines(po),
      CentralPoService.coreAllocations(po),
      core,
    );
    const release = new Set<string>(); // branches whose pending transfers go
    for (const f of figures) {
      for (const [b, c] of f.cells) {
        const next = wanted.get(`${f.line.id}\u0000${b}`) ?? 0;
        if (next < c.dispatched) {
          throw new ConflictException({
            code: 'PO_ALLOCATION_BELOW_SENT',
            message: `${items.get(f.line.id)?.description ?? 'A line'}: ${milliToQty(c.dispatched)} already left for that branch, so its allocation can’t go below it.`,
            details: {
              purchaseOrderItemId: f.line.id,
              businessId: b,
              sentBase: milliToQty(c.dispatched),
            },
          });
        }
        if (next < c.onTransfer) release.add(b);
      }
    }
    const pending = core.filter(
      (t) =>
        release.has(t.toBusinessId) &&
        (t.status === 'requested' || t.status === 'approved'),
    );
    const cancelled: string[] = [];
    for (const t of pending) {
      await this.transfers.cancel(
        businessId,
        t.transferId,
        {
          idempotencyKey: `rx51-edit:${keyHash(dto.idempotencyKey)}:${t.transferId}`,
          reason: `Allocation of PO ${po.orderNumber} changed`,
        },
        actor,
      );
      cancelled.push(t.transferId);
    }

    await this.prisma.$transaction(async (tx) => {
      await CentralPoService.assertLeaseInTx(tx, businessId, id, token);
      const fresh = await tx.purchaseOrder.findFirst({
        where: { id, businessId },
        select: { status: true },
      });
      if (!fresh || fresh.status === 'cancelled') {
        throw new ConflictException({
          code: 'PO_ALLOCATION_CLOSED',
          message: 'This order is cancelled, so its allocation can’t change.',
          details: { status: fresh?.status ?? null },
        });
      }
      const before = new Map(
        po.allocations.map((a) => [
          `${a.purchaseOrderItemId}\u0000${a.toBusinessId}`,
          a,
        ]),
      );
      await tx.purchaseOrderAllocation.deleteMany({
        where: { businessId, purchaseOrderId: id },
      });
      const rows = [...wanted.entries()]
        .filter(([, qty]) => qty > 0)
        .map(([k, qty]) => {
          const [itemId, b] = k.split('\u0000');
          const was = before.get(k);
          // An unchanged row keeps what a short receipt took off it.
          const keepShort =
            was && qtyToMilli(was.qtyBase.toString()) === qty
              ? was.shortBase
              : new Prisma.Decimal(0);
          return {
            businessId,
            purchaseOrderId: id,
            purchaseOrderItemId: itemId,
            toBusinessId: b,
            qtyBase: milliToQty(qty),
            shortBase: keepShort,
            sortOrder: branchesInOrder.indexOf(b),
            updatedBy: actor.userId,
          };
        });
      if (rows.length) {
        await tx.purchaseOrderAllocation.createMany({ data: rows });
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'purchase_order.allocation_set',
          resource: 'purchase_order',
          resourceId: id,
          details: {
            purchaseOrderId: id,
            rows: rows.length,
            branches: branchesInOrder,
            cancelledTransfers: cancelled,
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
  }

  // ── Create transfers ───────────────────────────────────────────────

  /**
   * One transfer per branch from what is received and still allocated
   * (short receipt split pro rata, `centralPoPlan`), each created by the
   * transfer service as the warehouse (challan or invoice decided at
   * dispatch). Then a closed line's unmet allocation is settled as short.
   * A branch the transfer service refuses is reported, not fatal.
   */
  async createTransfers(
    businessId: string,
    id: string,
    idempotencyKey: string,
    actor: InventoryActor,
  ): Promise<{
    results: PoAllocationRunResultDto[];
    allocation: PoAllocationViewDto;
  }> {
    await this.assertWarehouse(businessId);
    const head = await this.load(this.prisma, businessId, id);
    if (head.status === 'cancelled') {
      throw new ConflictException({
        code: 'PO_ALLOCATION_CLOSED',
        message: 'This order is cancelled; nothing can be sent from it.',
        details: { status: head.status },
      });
    }
    const token = await this.acquireLease(businessId, id, idempotencyKey);
    try {
      const results = await this.run(
        businessId,
        id,
        idempotencyKey,
        token,
        actor,
      );
      return { results, allocation: await this.view(businessId, id) };
    } finally {
      await this.releaseLease(businessId, id, token);
    }
  }

  private async run(
    businessId: string,
    id: string,
    runKey: string,
    token: string,
    actor: InventoryActor,
  ): Promise<PoAllocationRunResultDto[]> {
    const po = await this.load(this.prisma, businessId, id);
    const partners = await this.transfers.partnersOf(businessId);
    const names = new Map(partners.map((p) => [p.id, p.name]));
    const { core } = await this.transfersOf(this.prisma, businessId, po);
    const allocations = CentralPoService.coreAllocations(po);
    const lines = CentralPoService.coreLines(po);
    // Planned from every live transfer (a retry's earlier transfers count,
    // so nothing is ever planned twice); branches the warehouse can no
    // longer send to are left out of the split, as in the preview.
    const figures = centralPoFigures(lines, allocations, core);
    const order = branchOrder(allocations);
    const plan = centralPoPlan(
      figures.map((f) => ({
        ...f,
        cells: new Map([...f.cells].filter(([b]) => names.has(b))),
      })),
      order,
    );
    const gone = order.filter(
      (b) =>
        !names.has(b) &&
        figures.some((f) => (f.cells.get(b)?.want ?? 0) > 0 && f.available > 0),
    );
    const done = new Map(
      po.allocationTransfers
        .filter((l) => l.runKey === runKey)
        .map((l) => [l.toBusinessId, l]),
    );
    if (plan.size === 0 && done.size === 0 && gone.length === 0) {
      // Nothing to send, but a closed line may still owe its short settlement.
      if ((await this.settleShort(businessId, id, actor)) > 0) return [];
      throw new ConflictException({
        code: 'PO_ALLOCATION_NOTHING_TO_SEND',
        message:
          'Nothing received on this order is waiting for a branch. Receive the goods, or allocate them first.',
      });
    }
    const items = new Map(po.items.map((i) => [i.id, i]));
    const results: PoAllocationRunResultDto[] = [];
    for (const b of order) {
      const planned = plan.get(b);
      const prior = done.get(b);
      if (prior) {
        results.push({
          businessId: b,
          name: names.get(b) ?? '',
          status: 'replayed',
          transferId: prior.transferId,
          lines: linkLines(prior.lines).length,
          code: null,
          message: null,
        });
        continue;
      }
      if (gone.includes(b)) {
        results.push({
          businessId: b,
          name: '',
          status: 'failed',
          transferId: null,
          lines: 0,
          code: 'TRANSFER_PARTNER_NOT_FOUND',
          message: 'The warehouse can’t send stock to this branch any more.',
        });
        continue;
      }
      if (!planned?.length) continue;
      results.push(
        await this.createOne(
          businessId,
          po,
          b,
          names.get(b)!,
          planned,
          items,
          { runKey, token },
          actor,
        ),
      );
    }
    await this.settleShort(businessId, id, actor);
    await this.prisma.auditLog
      .create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'purchase_order.allocation_transfers',
          resource: 'purchase_order',
          resourceId: id,
          details: {
            purchaseOrderId: id,
            run: keyHash(runKey),
            created: results
              .filter((r) => r.status === 'created')
              .map((r) => r.transferId),
            failed: results
              .filter((r) => r.status === 'failed')
              .map((r) => r.businessId),
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      })
      .catch((e: unknown) =>
        this.logger.error(`PO ${id} run audit failed: ${(e as Error).message}`),
      );
    return results;
  }

  private async createOne(
    businessId: string,
    po: PoRow,
    branch: string,
    name: string,
    planned: ReadonlyArray<{ itemId: string; qty: number }>,
    items: Map<string, PoRow['items'][number]>,
    attempt: { runKey: string; token: string },
    actor: InventoryActor,
  ): Promise<PoAllocationRunResultDto> {
    const { runKey, token } = attempt;
    const lines = planned.map((p) => {
      const item = items.get(p.itemId)!;
      const qty = Number(milliToQty(p.qty));
      return item.catalogItemId
        ? {
            catalogItemId: item.catalogItemId,
            ...(item.variantId ? { variantId: item.variantId } : {}),
            qty,
          }
        : { inventoryItemId: item.inventoryItemId, qty };
    });
    try {
      const { transfer, idempotentReplay } = await this.transfers.create(
        businessId,
        {
          fromBusinessId: businessId,
          toBusinessId: branch,
          lines,
          note: `From PO ${po.orderNumber}`,
          idempotencyKey: `rx51:${po.id}:${branch}:${keyHash(runKey)}`,
        },
        actor,
        {
          inTx: async (tx, transferId, made) => {
            if (made.length !== planned.length) {
              throw new ConflictException({
                code: 'PO_ALLOCATION_STOCK_LINK_CHANGED',
                message:
                  'Two lines of this order now move the same stock item at the warehouse. Fix the products’ stock links, then try again.',
                details: { purchaseOrderItemId: planned[0]?.itemId ?? null },
              });
            }
            // Still this attempt's order, and still within what was received
            // and what the branch is allocated (fresh, under the row lock).
            await CentralPoService.assertLeaseInTx(
              tx,
              businessId,
              po.id,
              token,
            );
            await this.assertWithinInTx(tx, businessId, po.id, branch, planned);
            made.forEach((m, i) => {
              const item = items.get(planned[i].itemId)!;
              if (m.fromItemId !== item.inventoryItemId) {
                throw new ConflictException({
                  code: 'PO_ALLOCATION_STOCK_LINK_CHANGED',
                  message: `${item.description ?? 'A line'} is now linked to another stock item at the warehouse than the one this order received into. Fix the product’s stock link, then try again.`,
                  details: { purchaseOrderItemId: item.id },
                });
              }
            });
            await tx.purchaseOrderTransfer.create({
              data: {
                businessId,
                purchaseOrderId: po.id,
                toBusinessId: branch,
                transferId,
                runKey,
                lines: made.map((m, i) => ({
                  lineNo: m.lineNo,
                  purchaseOrderItemId: planned[i].itemId,
                })) as unknown as Prisma.InputJsonValue,
                createdBy: actor.userId,
              },
            });
          },
        },
      );
      return {
        businessId: branch,
        name,
        status: idempotentReplay ? 'replayed' : 'created',
        transferId: transfer.id,
        lines: lines.length,
        code: null,
        message: null,
      };
    } catch (err) {
      if (!(err instanceof HttpException)) throw err;
      const body = err.getResponse() as
        { code?: string; message?: string | string[] } | string;
      const code = typeof body === 'object' ? (body.code ?? null) : null;
      const message =
        typeof body === 'object'
          ? Array.isArray(body.message)
            ? body.message.join(' ')
            : (body.message ?? null)
          : body;
      return {
        businessId: branch,
        name,
        status: 'failed',
        transferId: null,
        lines: 0,
        code,
        message,
      };
    }
  }

  /**
   * The backstop under the lock: what this transfer adds to a line never
   * takes it past what was received, nor the branch past its allocation.
   */
  private async assertWithinInTx(
    tx: Tx,
    businessId: string,
    id: string,
    branch: string,
    planned: ReadonlyArray<{ itemId: string; qty: number }>,
  ): Promise<void> {
    const po = await this.load(tx, businessId, id);
    const { core } = await this.transfersOf(tx, businessId, po);
    const figures = centralPoFigures(
      CentralPoService.coreLines(po),
      CentralPoService.coreAllocations(po),
      core,
    );
    for (const p of planned) {
      const f = figures.find((x) => x.line.id === p.itemId);
      const want = f?.cells.get(branch)?.want ?? 0;
      if (!f || p.qty > f.available || p.qty > want) throw busy();
    }
  }

  /**
   * Short receipt: a closed line with nothing left to send takes each
   * branch's unmet want off its allocation (recorded in `short_base`).
   */
  private async settleShort(
    businessId: string,
    id: string,
    actor: InventoryActor,
  ): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "purchase_orders"
        WHERE "business_id" = ${businessId} AND "id" = ${id} FOR UPDATE`;
      const po = await this.load(tx, businessId, id);
      const { core } = await this.transfersOf(tx, businessId, po);
      const changes = shortSettlement(
        centralPoFigures(
          CentralPoService.coreLines(po),
          CentralPoService.coreAllocations(po),
          core,
        ),
      );
      for (const c of changes) {
        await tx.purchaseOrderAllocation.updateMany({
          where: {
            businessId,
            purchaseOrderId: id,
            purchaseOrderItemId: c.itemId,
            toBusinessId: c.toBusinessId,
          },
          data: {
            qtyBase: milliToQty(c.qty),
            shortBase: { increment: milliToQty(c.addShort) },
            updatedBy: actor.userId,
          },
        });
      }
      return changes.length;
    });
  }
}

function baseUnitOf(
  item: { inventoryItem?: { baseUnit: string } | null } | undefined,
): string {
  return item?.inventoryItem?.baseUnit ?? 'pc';
}

function busy() {
  return new ConflictException({
    code: 'PO_ALLOCATION_BUSY',
    message:
      'Transfers are being created from this order right now. Wait a moment and refresh.',
  });
}

function invalid(
  index: number,
  reason: string,
  e: { purchaseOrderItemId: string; businessId: string },
) {
  const message =
    reason === 'line'
      ? 'An allocation names a line that isn’t on this order.'
      : reason === 'duplicate'
        ? 'A branch is on the same line twice. Enter it once.'
        : reason === 'qty'
          ? 'Enter a quantity of zero or more.'
          : 'The warehouse can’t send stock to that branch.';
  return new UnprocessableEntityException({
    code: 'PO_ALLOCATION_INVALID',
    message,
    details: {
      index,
      purchaseOrderItemId: e.purchaseOrderItemId,
      businessId: e.businessId,
      reason,
    },
  });
}
