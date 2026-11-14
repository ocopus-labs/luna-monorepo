import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CENTRAL_PO_RUN_LEASE_MS,
  isWarehouse,
  milliToQty,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { TransferService, type InventoryActor } from 'src/modules/inventory';
import {
  branchOrder,
  centralPoPlan,
  figuresState,
  shortSettlement,
  type CoreLineFigures,
  type CoreTransfer,
} from './central-po-core';
import {
  PO_INCLUDE,
  allocKey,
  allocationClosed,
  allocationRows,
  assertSameStockItems,
  branchList,
  busy,
  coreAllocations,
  coreTransferOf,
  exceedsFigures,
  goneBranches,
  keyHash,
  leaseHeld,
  leaseStillOurs,
  lineView,
  liveFigures,
  partnerGoneResult,
  pendingTransfers,
  poFigures,
  readAllocationRequest,
  refusedResult,
  releasedBranches,
  replayedResult,
  resultIds,
  sameStockItemTwice,
  transferLinesFor,
  transferViews,
  type AllocationRequest,
  type Partner,
  type Plan,
  type PlannedLines,
  type PoItem,
  type PoLink,
  type PoRow,
  type TransferRow,
} from './central-po-steps';
import type {
  PoAllocationRunResultDto,
  PoAllocationViewDto,
  SetPoAllocationsDto,
} from './dto/central-po.dto';

type Tx = Prisma.TransactionClient;

/** One of the warehouse's orders. */
interface PoKey {
  businessId: string;
  id: string;
}

/** The order an attempt works on, and who acts. */
interface PoScope extends PoKey {
  actor: InventoryActor;
}

/** An edit holding the order's lease. */
interface EditAttempt extends PoScope {
  idempotencyKey: string;
  token: string;
}

/** A run holding the order's lease, with what it read up front. */
interface RunAttempt extends PoScope {
  runKey: string;
  token: string;
  po: PoRow;
  names: Map<string, string>;
  items: Map<string, PoItem>;
}

/** What a run plans from the figures it read. */
interface RunPlan {
  order: string[];
  plan: Plan;
  gone: string[];
  done: Map<string, PoLink>;
}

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
 * in `central-po-core.ts`, the pure steps in `central-po-steps.ts`. One run
 * at a time per order (a row lease); a retried run (same key) plans exactly
 * what its first attempt planned and replays the transfers it already made.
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
    key: PoKey,
  ): Promise<PoRow> {
    const po = await db.purchaseOrder.findFirst({
      where: { id: key.id, businessId: key.businessId },
      include: PO_INCLUDE,
    });
    if (!po) throw new NotFoundException('Purchase order not found');
    return po;
  }

  /** The order's transfers (the warehouse is their source), in core form. */
  private async transfersOf(
    db: Pick<Tx, 'stockTransfer'>,
    key: PoKey,
    po: Pick<PoRow, 'allocationTransfers'>,
  ) {
    const ids = po.allocationTransfers.map((l) => l.transferId);
    if (!ids.length) return { core: [] as CoreTransfer[], rows: [] };
    const rows = await db.stockTransfer.findMany({
      where: { businessId: key.businessId, id: { in: ids } },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
      orderBy: { createdAt: 'asc' },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const core: CoreTransfer[] = [];
    for (const link of po.allocationTransfers) {
      const t = byId.get(link.transferId);
      if (t) core.push(coreTransferOf(link, t));
    }
    return { core, rows };
  }

  /** The order and its figures, read through `db` (a tx or the client). */
  private async figuresOf(
    db: Pick<Tx, 'purchaseOrder' | 'stockTransfer'>,
    key: PoKey,
  ): Promise<{ po: PoRow; core: CoreTransfer[]; figures: CoreLineFigures[] }> {
    const po = await this.load(db, key);
    const { core } = await this.transfersOf(db, key, po);
    return { po, core, figures: poFigures(po, core) };
  }

  /**
   * Take the order's lease for one attempt (a run or an edit): free or
   * expired only, never shared, so one attempt's release can't free
   * another's. Returns the attempt's token; 409 `PO_ALLOCATION_BUSY` when
   * held.
   */
  private async acquireLease(order: PoKey, key: string): Promise<string> {
    const token = `${keyHash(key)}:${randomUUID().slice(0, 12)}`;
    const now = new Date();
    const lease = await this.prisma.purchaseOrder.updateMany({
      where: {
        id: order.id,
        businessId: order.businessId,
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

  private async releaseLease(order: PoKey, token: string) {
    const { businessId, id } = order;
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

  /** Runs `work` holding the order's lease; always releases this token. */
  private async withLease<T>(
    order: PoKey,
    key: string,
    work: (token: string) => Promise<T>,
  ): Promise<T> {
    const token = await this.acquireLease(order, key);
    try {
      return await work(token);
    } finally {
      await this.releaseLease(order, token);
    }
  }

  /**
   * Inside a write's transaction: lock the order row and check this attempt
   * still holds the lease (it may have expired and been taken by another).
   */
  private static async assertLeaseInTx(
    tx: Tx,
    order: PoKey,
    token: string,
  ): Promise<void> {
    const { businessId, id } = order;
    await tx.$queryRaw`SELECT "id" FROM "purchase_orders"
      WHERE "business_id" = ${businessId} AND "id" = ${id} FOR UPDATE`;
    const fresh = await tx.purchaseOrder.findFirst({
      where: { id, businessId },
      select: { allocationLeaseKey: true, allocationLeaseUntil: true },
    });
    if (!leaseStillOurs(fresh, token)) throw busy();
  }

  // ── Read ───────────────────────────────────────────────────────────

  async view(businessId: string, id: string): Promise<PoAllocationViewDto> {
    const po = await this.load(this.prisma, { businessId, id });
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
    const { partners } = await this.transfers.partnersOf(businessId);
    const transfers = await this.transfersOf(
      this.prisma,
      { businessId, id },
      po,
    );
    return CentralPoService.build(po, partners, transfers, new Date());
  }

  private static build(
    po: PoRow,
    partners: readonly Partner[],
    transfers: { core: readonly CoreTransfer[]; rows: readonly TransferRow[] },
    now: Date,
  ): PoAllocationViewDto {
    const { core, rows } = transfers;
    const allocations = coreAllocations(po);
    const figures = poFigures(po, core);
    const order = branchOrder(allocations, core);
    const live = new Set(partners.map((p) => p.id));
    const plan = centralPoPlan(liveFigures(figures, live), order);
    const open = po.status !== 'cancelled' && !leaseHeld(po, now);
    const items = new Map(po.items.map((i) => [i.id, i]));
    return {
      purchaseOrderId: po.id,
      warehouse: true,
      editable: open,
      state: figuresState(figures),
      // Something to send, or a closed line's shortfall to settle.
      canCreateTransfers:
        open && (plan.size > 0 || shortSettlement(figures).length > 0),
      branches: branchList(partners, order, live),
      lines: figures.map((f) => lineView(f, plan, items.get(f.line.id))),
      transfers: transferViews(rows),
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
    const po = await this.load(this.prisma, { businessId, id });
    if (po.status === 'cancelled') throw allocationClosed(po, 'edit');
    if (leaseHeld(po, new Date())) throw busy();
    const { partners } = await this.transfers.partnersOf(businessId);
    const items = new Map(po.items.map((i) => [i.id, i]));
    // Validate the request on its own.
    const req = readAllocationRequest(
      {
        businessId,
        items,
        known: new Set(
          po.allocations.map((a) =>
            allocKey(a.purchaseOrderItemId, a.toBusinessId),
          ),
        ),
        partnerIds: new Set(partners.map((p) => p.id)),
      },
      dto.entries,
    );
    // Hold the order (no run meanwhile), then check against fresh figures.
    const key = dto.idempotencyKey;
    await this.withLease({ businessId, id }, key, (token) =>
      this.applyAllocations(
        { businessId, id, actor, idempotencyKey: key, token },
        { ...req, items },
      ),
    );
    return this.view(businessId, id);
  }

  private async applyAllocations(
    attempt: EditAttempt,
    req: AllocationRequest & { items: Map<string, PoItem> },
  ): Promise<void> {
    const { businessId, id } = attempt;
    const { po, core, figures } = await this.figuresOf(this.prisma, {
      businessId,
      id,
    });
    const release = releasedBranches(figures, req.wanted, req.items);
    const cancelled = await this.cancelPending(
      attempt,
      po,
      pendingTransfers(core, release),
    );
    await this.prisma.$transaction((tx) =>
      this.writeAllocationsInTx(tx, attempt, { po, req, cancelled }),
    );
  }

  /** Cancels the released branches' pending transfers, one at a time. */
  private async cancelPending(
    attempt: EditAttempt,
    po: PoRow,
    pending: readonly CoreTransfer[],
  ): Promise<string[]> {
    const cancelled: string[] = [];
    for (const t of pending) {
      await this.transfers.cancel(
        attempt.businessId,
        t.transferId,
        {
          idempotencyKey: `rx51-edit:${keyHash(attempt.idempotencyKey)}:${t.transferId}`,
          reason: `Allocation of PO ${po.orderNumber} changed`,
        },
        attempt.actor,
      );
      cancelled.push(t.transferId);
    }
    return cancelled;
  }

  private async writeAllocationsInTx(
    tx: Tx,
    attempt: EditAttempt,
    edit: { po: PoRow; req: AllocationRequest; cancelled: string[] },
  ): Promise<void> {
    const { businessId, id, actor, token } = attempt;
    await CentralPoService.assertLeaseInTx(tx, { businessId, id }, token);
    const fresh = await tx.purchaseOrder.findFirst({
      where: { id, businessId },
      select: { status: true },
    });
    if (!fresh || fresh.status === 'cancelled') {
      throw allocationClosed(fresh, 'edit');
    }
    await tx.purchaseOrderAllocation.deleteMany({
      where: { businessId, purchaseOrderId: id },
    });
    const rows = allocationRows(edit.po.allocations, edit.req, {
      businessId,
      purchaseOrderId: id,
      updatedBy: actor.userId,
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
          branches: edit.req.branchesInOrder,
          cancelledTransfers: edit.cancelled,
        } as object,
        ipAddress: actor.context?.ipAddress,
        userAgent: actor.context?.userAgent,
      },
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
    const head = await this.load(this.prisma, { businessId, id });
    if (head.status === 'cancelled') throw allocationClosed(head, 'run');
    return this.withLease({ businessId, id }, idempotencyKey, async (token) => {
      const results = await this.run(
        { businessId, id, actor },
        idempotencyKey,
        token,
      );
      return { results, allocation: await this.view(businessId, id) };
    });
  }

  private async run(
    scope: PoScope,
    runKey: string,
    token: string,
  ): Promise<PoAllocationRunResultDto[]> {
    const { businessId, id } = scope;
    const po = await this.load(this.prisma, { businessId, id });
    const { partners } = await this.transfers.partnersOf(businessId);
    const names = new Map(partners.map((p) => [p.id, p.name]));
    const { core } = await this.transfersOf(
      this.prisma,
      { businessId, id },
      po,
    );
    const planned = CentralPoService.planRun(po, core, names, runKey);
    if (CentralPoService.nothingToRun(planned)) {
      return this.settleOrRefuse(scope);
    }
    const attempt: RunAttempt = {
      ...scope,
      runKey,
      token,
      po,
      names,
      items: new Map(po.items.map((i) => [i.id, i])),
    };
    const results: PoAllocationRunResultDto[] = [];
    for (const b of planned.order) {
      const result = await this.runBranch(attempt, planned, b);
      if (result) results.push(result);
    }
    await this.settleShort(scope);
    await this.auditRun(attempt, results);
    return results;
  }

  /**
   * Planned from every live transfer (a retry's earlier transfers count, so
   * nothing is ever planned twice); branches the warehouse can no longer
   * send to are left out of the split, as in the preview.
   */
  private static planRun(
    po: PoRow,
    core: readonly CoreTransfer[],
    names: Map<string, string>,
    runKey: string,
  ): RunPlan {
    const figures = poFigures(po, core);
    const order = branchOrder(coreAllocations(po));
    return {
      order,
      plan: centralPoPlan(liveFigures(figures, names), order),
      gone: goneBranches(order, figures, names),
      done: new Map(
        po.allocationTransfers
          .filter((l) => l.runKey === runKey)
          .map((l) => [l.toBusinessId, l]),
      ),
    };
  }

  /** Nothing to send, but a closed line may still owe its short settlement. */
  private async settleOrRefuse(scope: PoScope): Promise<[]> {
    if ((await this.settleShort(scope)) > 0) return [];
    throw new ConflictException({
      code: 'PO_ALLOCATION_NOTHING_TO_SEND',
      message:
        'Nothing received on this order is waiting for a branch. Receive the goods, or allocate them first.',
    });
  }

  private static nothingToRun(p: RunPlan): boolean {
    return p.plan.size === 0 && p.done.size === 0 && p.gone.length === 0;
  }

  /** One branch of a run: replayed, refused as gone, created, or skipped. */
  private async runBranch(
    attempt: RunAttempt,
    p: RunPlan,
    branch: string,
  ): Promise<PoAllocationRunResultDto | null> {
    const target = { branch, name: attempt.names.get(branch) ?? '' };
    const prior = p.done.get(branch);
    if (prior) return replayedResult(target, prior);
    if (p.gone.includes(branch)) return partnerGoneResult(target);
    const planned = p.plan.get(branch);
    if (!planned?.length) return null;
    return this.createOne(attempt, branch, planned);
  }

  private async auditRun(
    attempt: RunAttempt,
    results: readonly PoAllocationRunResultDto[],
  ): Promise<void> {
    const { businessId, id, actor } = attempt;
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
            run: keyHash(attempt.runKey),
            created: resultIds(results, 'created', (r) => r.transferId),
            failed: resultIds(results, 'failed', (r) => r.businessId),
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      })
      .catch((e: unknown) =>
        this.logger.error(`PO ${id} run audit failed: ${(e as Error).message}`),
      );
  }

  private async createOne(
    attempt: RunAttempt,
    branch: string,
    planned: PlannedLines,
  ): Promise<PoAllocationRunResultDto> {
    const { businessId, po, runKey, actor } = attempt;
    const name = attempt.names.get(branch)!;
    const lines = transferLinesFor(planned, attempt.items);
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
          inTx: (tx, transferId, made) =>
            this.linkInTx(tx, attempt, { branch, planned, transferId, made }),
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
      return refusedResult({ branch, name }, err);
    }
  }

  /**
   * Inside the transfer's own transaction: still this attempt's order, still
   * within what was received and what the branch is allocated (fresh, under
   * the row lock), the same stock items; then the link row.
   */
  private async linkInTx(
    tx: Tx,
    attempt: RunAttempt,
    link: {
      branch: string;
      planned: PlannedLines;
      transferId: string;
      made: ReadonlyArray<{ lineNo: number; fromItemId: string }>;
    },
  ): Promise<void> {
    const { businessId, po, token, items } = attempt;
    const { branch, planned, made } = link;
    if (made.length !== planned.length) throw sameStockItemTwice(planned);
    await CentralPoService.assertLeaseInTx(
      tx,
      { businessId, id: po.id },
      token,
    );
    await this.assertWithinInTx(tx, { businessId, id: po.id }, branch, planned);
    assertSameStockItems(made, planned, items);
    await tx.purchaseOrderTransfer.create({
      data: {
        businessId,
        purchaseOrderId: po.id,
        toBusinessId: branch,
        transferId: link.transferId,
        runKey: attempt.runKey,
        lines: made.map((m, i) => ({
          lineNo: m.lineNo,
          purchaseOrderItemId: planned[i].itemId,
        })) as unknown as Prisma.InputJsonValue,
        createdBy: attempt.actor.userId,
      },
    });
  }

  /**
   * The backstop under the lock: what this transfer adds to a line never
   * takes it past what was received, nor the branch past its allocation.
   */
  private async assertWithinInTx(
    tx: Tx,
    order: PoKey,
    branch: string,
    planned: PlannedLines,
  ): Promise<void> {
    const { figures } = await this.figuresOf(tx, order);
    if (exceedsFigures(figures, branch, planned)) throw busy();
  }

  /**
   * Short receipt: a closed line with nothing left to send takes each
   * branch's unmet want off its allocation (recorded in `short_base`).
   */
  private async settleShort(scope: PoScope): Promise<number> {
    const { businessId, id, actor } = scope;
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "purchase_orders"
        WHERE "business_id" = ${businessId} AND "id" = ${id} FOR UPDATE`;
      const { figures } = await this.figuresOf(tx, scope);
      const changes = shortSettlement(figures);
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
