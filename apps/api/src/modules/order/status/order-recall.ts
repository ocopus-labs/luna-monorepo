// CH-5b: OrderService.recallOrder (BE-ORD-08) as named steps: who may
// recall → (under the order lock) the window and returns rules → re-stamp
// and re-seat → conditional write → audit; then the event and the table
// pack's floor event.
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import { OrderStatusChangedEvent } from 'src/lib/events';
import {
  AfterCommitEffects,
  type OrderRecallContext,
} from 'src/lib/orders/order-lifecycle';
import { RECALL_WINDOW_MINUTES } from '../config/order.config';
import type { OrderAuditEntry, OrderItem } from '../interfaces';
import type {
  LockedOrder,
  OrderRecallDeps,
  OrderWithTable,
  RecallOrderInput,
  Tx,
} from '../interfaces/order-status.interface';
import { reloadOrder } from './status-facts';

/** A bill that took money (only those can have a return). */
const TOOK_MONEY = ['paid', 'partially_refunded', 'refunded'];

interface RecallWindow {
  /** QA P0-1: the KDS Complete is kitchen done (`serving`); the kitchen recalls that too. */
  fromServing: boolean;
  doneAt: Date | null;
}

interface RecallTx {
  input: RecallOrderInput;
  existing: LockedOrder;
  effects: AfterCommitEffects;
  deps: OrderRecallDeps;
}

const roleRank = (input: RecallOrderInput) =>
  getRoleRank(input.actor?.role ?? '');

const kdsStaffRecall = (input: RecallOrderInput) =>
  input.opts.source === 'kds' &&
  roleRank(input) >= getRoleRank(USER_ROLES.STAFF);

/** A STAFF member recalls only from the kitchen display of a business that has it on. */
async function recallsFromKds(
  deps: OrderRecallDeps,
  input: RecallOrderInput,
): Promise<boolean> {
  if (!kdsStaffRecall(input)) return false;
  const business = await deps.prisma.business.findUnique({
    where: { id: input.businessId },
    select: { enabledFeatures: true },
  });
  return business?.enabledFeatures?.includes('kds') === true;
}

async function assertMayRecall(
  deps: OrderRecallDeps,
  input: RecallOrderInput,
): Promise<void> {
  if (roleRank(input) >= getRoleRank(USER_ROLES.MANAGER)) return;
  if (await recallsFromKds(deps, input)) return;
  throw new ForbiddenException({
    code: 'ORDER_RECALL_REQUIRES_MANAGER',
    message:
      'Only a manager, or the kitchen display, can bring back a completed order.',
  });
}

/** When a served order went out (its `servingAt`), if it can be read. */
function servedAtOf(existing: LockedOrder): Date | null {
  const v = (existing.timestamps as { servingAt?: unknown } | null)?.servingAt;
  const d = typeof v === 'string' ? new Date(v) : null;
  return d && Number.isFinite(d.getTime()) ? d : null;
}

/** A served order is timed from when it went out; a closed one from its completion. */
function recallWindowOf(existing: LockedOrder): RecallWindow {
  const fromServing = existing.status === 'serving';
  return {
    fromServing,
    doneAt: fromServing ? servedAtOf(existing) : existing.actualCompletionTime,
  };
}

/** The completion the recall is timed from; refuses one that can't be recalled. */
function recallDoneAt(ctx: RecallTx, window: RecallWindow): Date {
  const { existing } = ctx;
  const done = existing.status === 'completed' || window.fromServing;
  if (!done || !window.doneAt) {
    throw new ConflictException({
      code: 'ORDER_RECALL_NOT_ALLOWED',
      message: done
        ? 'This order has no completion time, so it can’t be recalled.'
        : `This order is ${existing.status}, not completed.`,
      details: { status: existing.status },
    });
  }
  const doneAt = window.doneAt;
  const passed =
    ctx.input.now.getTime() - doneAt.getTime() > RECALL_WINDOW_MINUTES * 60_000;
  if (!passed) return doneAt;
  throw new ConflictException({
    code: 'ORDER_RECALL_WINDOW_PASSED',
    message: `Orders can only be recalled within ${RECALL_WINDOW_MINUTES} minutes of completion.`,
    details: {
      completedAt: doneAt.toISOString(),
      minutes: RECALL_WINDOW_MINUTES,
    },
  });
}

/**
 * ORD-4: a bill that took a return stays closed: reopened, it could be
 * re-priced under the values its returns were priced from. Only a bill that
 * took money can have one (no extra statement else).
 */
async function assertNoReturns(
  tx: Tx,
  ctx: RecallTx,
  window: RecallWindow,
): Promise<void> {
  const { existing, input } = ctx;
  if (window.fromServing || !TOOK_MONEY.includes(existing.paymentStatus)) {
    return;
  }
  const returns = await tx.salesReturn.count({
    where: { businessId: input.businessId, orderId: input.orderId },
  });
  if (returns <= 0) return;
  throw new ConflictException({
    code: 'ORDER_RECALL_NOT_ALLOWED',
    message:
      'This bill already has a return, so it can’t be reopened. Start a new order instead.',
    details: { status: existing.status, hasReturns: true },
  });
}

/**
 * Only a closed order is marked recalled (its first close already used stock
 * and earned points; it goes back out by closing again). QA P1-5: the party
 * is back at its table. The table pack's `onRecall` (ORD-2) seats a free (or
 * reserved) table again for this order, so closing it frees it again; one
 * someone else took meanwhile is left to them. Returns the re-seat outcome.
 */
async function reopenClosed(
  tx: Tx,
  ctx: RecallTx,
  timestamps: Record<string, unknown>,
  at: string,
): Promise<string | null> {
  const { existing, input } = ctx;
  timestamps.recalledAt = at;
  delete timestamps.completedAt;
  timestamps.recallTable = null;
  const recall: OrderRecallContext = {
    businessId: input.businessId,
    order: {
      id: input.orderId,
      orderNumber: existing.orderNumber,
      orderType: existing.orderType,
      tableId: existing.tableId,
    },
    staffId: input.staffId,
    staffName: input.actor?.name ?? null,
    afterCommit: ctx.effects.add,
  };
  await ctx.deps.lifecycle.onRecall(tx, recall);
  if (!recall.table) return null;
  timestamps.recallTable = recall.table.recallTable;
  return recall.table.outcome;
}

function recallTrail(
  ctx: RecallTx,
  doneAt: Date,
  reseated: string | null,
  at: string,
): OrderAuditEntry[] {
  const { opts, staffId } = ctx.input;
  return [
    ...((ctx.existing.auditTrail as unknown as OrderAuditEntry[]) ?? []),
    {
      action: 'order.recalled',
      performedBy: staffId,
      performedAt: at,
      details: {
        previousStatus: ctx.existing.status,
        completedAt: doneAt.toISOString(),
        source: opts.source ?? 'orders',
        ...(opts.reason ? { reason: opts.reason } : {}),
        ...(reseated ? { table: reseated } : {}),
      },
    },
  ];
}

/** The write matches only the completion read, so a second recall is a 409. */
async function writeRecall(
  tx: Tx,
  ctx: RecallTx,
  window: RecallWindow,
  data: {
    items: OrderItem[];
    timestamps: Record<string, unknown>;
    auditTrail: OrderAuditEntry[];
  },
): Promise<void> {
  const { existing, input } = ctx;
  const written = await tx.order.updateMany({
    where: {
      id: input.orderId,
      businessId: input.businessId,
      status: existing.status,
      ...(window.fromServing ? {} : { actualCompletionTime: window.doneAt }),
    },
    data: {
      status: 'ready',
      actualCompletionTime: null,
      items: data.items as unknown as object[],
      timestamps: data.timestamps as unknown as object,
      auditTrail: data.auditTrail as unknown as object[],
    },
  });
  if (written.count !== 1) {
    throw new ConflictException(
      'This order was changed by someone else. Refresh and try again.',
    );
  }
}

async function auditRecall(tx: Tx, ctx: RecallTx): Promise<void> {
  const { opts, businessId, staffId, orderId } = ctx.input;
  await tx.auditLog.create({
    data: {
      businessId,
      userId: staffId,
      action: 'order.recalled',
      resource: 'order',
      resourceId: orderId,
      details: {
        orderNumber: ctx.existing.orderNumber,
        source: opts.source ?? 'orders',
        ...(opts.reason ? { reason: opts.reason } : {}),
      } as object,
    },
  });
}

const readyAgain = (existing: LockedOrder) =>
  (existing.items as unknown as OrderItem[]).map((i) =>
    i.status === 'cancelled' ? i : { ...i, status: 'ready' as const },
  );

async function recallInTransaction(
  tx: Tx,
  ctx: RecallTx,
): Promise<{ order: OrderWithTable | null; previousStatus: string }> {
  const window = recallWindowOf(ctx.existing);
  const doneAt = recallDoneAt(ctx, window);
  await assertNoReturns(tx, ctx, window);
  const at = ctx.input.now.toISOString();
  const timestamps = (ctx.existing.timestamps ?? {}) as Record<string, unknown>;
  timestamps.readyAt = at;
  delete timestamps.servingAt;
  const reseated = window.fromServing
    ? null
    : await reopenClosed(tx, ctx, timestamps, at);
  const items = readyAgain(ctx.existing);
  const auditTrail = recallTrail(ctx, doneAt, reseated, at);
  await writeRecall(tx, ctx, window, { items, timestamps, auditTrail });
  await auditRecall(tx, ctx);
  return {
    order: await reloadOrder(tx, ctx.input),
    previousStatus: ctx.existing.status,
  };
}

export class OrderRecall {
  constructor(private readonly deps: OrderRecallDeps) {}

  async run(input: RecallOrderInput) {
    await assertMayRecall(this.deps, input);
    // ORD-2: the table pack's floor event for a re-seated table.
    const effects = new AfterCommitEffects();
    const { order, previousStatus } = await this.deps.withLockedOrder(
      input.businessId,
      input.orderId,
      (tx, existing) =>
        recallInTransaction(tx, { input, existing, effects, deps: this.deps }),
    );
    this.deps.events.emit(
      'order.status_changed',
      new OrderStatusChangedEvent(
        input.businessId,
        input.orderId,
        previousStatus,
        'ready',
        order,
      ),
    );
    // The re-seated table's floor event (ORD-2: queued by the table pack).
    await effects.run();
    return { message: 'Order recalled', order };
  }
}
