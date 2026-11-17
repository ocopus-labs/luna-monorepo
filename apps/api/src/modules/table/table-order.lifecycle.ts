import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import { TABLE_STATUSES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import {
  formatDateOnlyInTz,
  formatTimeInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import { emitTableUpdated } from 'src/lib/events';
import type {
  OrderAcceptContext,
  OrderBeforeCreateContext,
  OrderCreatedInTxContext,
  OrderKotContext,
  OrderKotExtras,
  OrderLifecycleHook,
  OrderMergeContext,
  OrderRecallContext,
  OrderSettleContext,
  OrderSplitContext,
  OrderTransferContext,
} from 'src/lib/orders/order-lifecycle';
import { bookingDueForTable } from 'src/lib/tables/reservation-seat.util';
import { releaseTableIfIdle } from 'src/lib/tables/table-release.util';
import { ORDER_TABLE_SELECT } from 'src/lib/tables/table-projection';
import { ensureTableQrPin } from 'src/lib/tables/table-qr-pin';
import { TableService } from './table.service';
import { seatOrderAtTable, type TableSeatOutcome } from './table-seat';

/** The floor event for a table an order just seated (BE-TBL-03). */
const seatedReason = (outcome: TableSeatOutcome) =>
  outcome === 'attached' ? 'order_attached' : 'session_started';

/**
 * CH-FX2: a split's target table, read in the split's transaction while
 * the source order is locked (the table row itself is not locked), in this
 * business; 404 when it isn't there.
 */
async function findSplitTarget(
  tx: Prisma.TransactionClient,
  ctx: OrderSplitContext,
): Promise<{ status: string; tableNumber: string }> {
  const table = await tx.table.findFirst({
    where: { id: ctx.targetTableId, businessId: ctx.businessId },
    select: { status: true, tableNumber: true },
  });
  if (!table) {
    throw new NotFoundException(`Table with ID ${ctx.targetTableId} not found`);
  }
  return table;
}

/**
 * ORD-2: what an order does to its table, moved out of `OrderService`
 * behind the order lifecycle hooks (`src/lib/orders/order-lifecycle.ts`).
 * Every write here goes through the order's transaction client; the floor
 * events and the best-effort booking link run after the commit. The rules
 * and their history are unchanged from the order service:
 *
 *  - create: the table must be this business's (ORD-11); a walk-in on a
 *    table reserved for a due booking asks staff (QA P1-6); a dine-in order
 *    takes its table in the order transaction (BE-POS-02); offline, a table
 *    taken out of service is dropped and flagged (§4.3).
 *  - accept: accepting a dine-in QR order seats its table (BE-OO-25).
 *  - transfer: the source frees only when no other open order is on it and
 *    the target is seated as the order's table (QA P1-2, P1-6).
 *  - merge: the source's table frees when nothing is left on it.
 *  - split: the target must be free; the split-off order's session starts
 *    after the split commits.
 *  - recall: a free table is seated again for the recalled order (QA P1-5).
 *  - settle: completing or cancelling frees the table under the one release
 *    rule (QA P1-1), except a recalled order's and a cancelled QR order's
 *    that the host seated (BE-OO-25), and (CQ-23, PD-14) a paid order that
 *    closed by itself: staff clear the table.
 *  - KOT: the table session's QR PIN, when PINs are on (BE-OO-26).
 */
@Injectable()
export class TableOrderLifecycle implements OrderLifecycleHook {
  readonly name = 'table';
  readonly order = 100;
  private readonly logger = new Logger(TableOrderLifecycle.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tables: TableService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async beforeCreate(ctx: OrderBeforeCreateContext): Promise<void> {
    if (!ctx.tableId) return;
    // Every id in the body must belong to this business (ORD-11, ORD-41): a
    // foreign tableId would otherwise be accepted by the FK, and completing
    // the order would free another tenant's table. The order's `table` in
    // the response is read here (display fields only, ORDER_TABLE_SELECT),
    // so the insert needs no read-back.
    const table = await this.prisma.table.findFirst({
      where: { id: ctx.tableId, businessId: ctx.businessId },
      select: ORDER_TABLE_SELECT,
    });
    if (!table) throw new NotFoundException('Table not found');
    const tablesOn = ctx.outlet.enabledFeatures.includes('tables');
    // A reserved table this order seats takes today's booking only when
    // staff chose "seat the booking" for one that is due (QA P1-6). Offline
    // the sale already happened, so it is a walk-in (the booking is left
    // waiting).
    let seatBooking = false;
    if (
      !ctx.offline &&
      ctx.orderType === 'dine_in' &&
      table.status === TABLE_STATUSES.RESERVED &&
      tablesOn
    ) {
      const zone =
        ctx.outlet.timezone && isValidTimeZone(ctx.outlet.timezone)
          ? ctx.outlet.timezone
          : 'UTC';
      const at = new Date();
      const due = await bookingDueForTable(this.prisma, {
        businessId: ctx.businessId,
        tableId: ctx.tableId,
        today: formatDateOnlyInTz(at, zone),
        nowHHmm: formatTimeInTz(at, zone),
      });
      if (due && !ctx.tableChoice) {
        throw new ConflictException({
          code: 'TABLE_RESERVED_NOW',
          message: `Table ${table.displayName || table.tableNumber} is booked for ${due.customerName} at ${due.time}. Seat the booking, or seat a walk-in?`,
          details: {
            tableId: ctx.tableId,
            reservation: due,
          },
        });
      }
      seatBooking = !!due && ctx.tableChoice === 'seat_booking';
    }
    // Offline: a table taken out of service during the outage can't be
    // seated; the order is kept without it and flagged (§4.3).
    let drop = false;
    if (
      ctx.lenient &&
      ctx.offline &&
      (table.status === TABLE_STATUSES.OUT_OF_SERVICE ||
        table.status === TABLE_STATUSES.MAINTENANCE)
    ) {
      drop = true;
      ctx.offline.flags.add('table_unseatable');
      ctx.offline.notes.unseatableTableId = ctx.tableId;
    }
    ctx.table = { row: table, drop, seat: tablesOn && !drop, seatBooking };
  }

  async afterCreateInTx(
    tx: Prisma.TransactionClient,
    ctx: OrderCreatedInTxContext,
  ): Promise<void> {
    const plan = ctx.create.table;
    const tableId = ctx.order.tableId;
    // A dine-in order takes its table in the same transaction (BE-POS-02):
    // the order and the table session commit or roll back together.
    if (!plan?.seat || ctx.order.orderType !== 'dine_in' || !tableId) return;
    const { businessId } = ctx;
    const outcome = await seatOrderAtTable(tx, {
      businessId,
      tableId,
      orderId: ctx.order.id,
      orderNumber: ctx.order.orderNumber,
      staffId: ctx.staffId,
      staffName: ctx.staffName,
    });
    if (outcome === 'already_occupied') return;
    await tx.auditLog.create({
      data: {
        businessId,
        userId: ctx.staffId || null,
        action: 'START_SESSION',
        resource: 'table',
        resourceId: tableId,
        details: {
          orderId: ctx.order.id,
          orderNumber: ctx.order.orderNumber,
          outcome,
        },
        ipAddress: ctx.request?.ipAddress,
        userAgent: ctx.request?.userAgent,
      },
    });
    // The table changed inside the order transaction: tell the floor once
    // it committed (BE-TBL-03).
    ctx.afterCommit(() =>
      emitTableUpdated(
        this.eventEmitter,
        businessId,
        tableId,
        'occupied',
        seatedReason(outcome),
      ),
    );
    // A reserved table was seated by this order: mark today's reservation
    // seated, best effort, as the manual session start does.
    if (outcome === 'started_from_reservation' && plan.seatBooking) {
      ctx.afterCommit(() => this.seatBookingBestEffort(businessId, tableId));
    }
  }

  async onAccept(
    tx: Prisma.TransactionClient,
    ctx: OrderAcceptContext,
  ): Promise<void> {
    const tableId = ctx.order.tableId;
    if (ctx.order.orderType !== 'dine_in' || !tableId) return;
    const { businessId } = ctx;
    // With the seated gate off a diner can order before staff seat them, and
    // the accepted order is the table's session from then on. A table
    // already seated keeps its session; one out of service or under
    // maintenance stays as it is (the order is still accepted).
    let seated: TableSeatOutcome | null = null;
    try {
      seated = await seatOrderAtTable(tx, {
        businessId,
        tableId,
        orderId: ctx.order.id,
        orderNumber: ctx.order.orderNumber,
        staffId: ctx.staffId,
        staffName: ctx.staffName,
        seatedByQrAccept: true,
      });
    } catch (err) {
      // Thrown before any write: an unusable table is left alone.
      if (!(err instanceof BadRequestException)) throw err;
    }
    if (!seated || seated === 'already_occupied') return;
    const outcome = seated;
    await tx.auditLog.create({
      data: {
        businessId,
        userId: ctx.staffId,
        action: 'START_SESSION',
        resource: 'table',
        resourceId: tableId,
        details: {
          orderId: ctx.order.id,
          orderNumber: ctx.order.orderNumber,
          outcome,
          trigger: 'order_accepted',
        },
      },
    });
    ctx.afterCommit(() =>
      emitTableUpdated(
        this.eventEmitter,
        businessId,
        tableId,
        'occupied',
        seatedReason(outcome),
      ),
    );
    // A reserved table seated by this accept: mark today's booking seated,
    // best effort, as a POS order does.
    if (outcome === 'started_from_reservation') {
      ctx.afterCommit(() => this.seatBookingBestEffort(businessId, tableId));
    }
  }

  async beforeTransfer(
    _tx: Prisma.TransactionClient,
    ctx: OrderTransferContext,
  ): Promise<void> {
    const { businessId, targetTableId } = ctx;
    // Read as it always was (the table service), before the order row moves.
    const targetTable = await this.tables.findByIdOrFail(
      businessId,
      targetTableId,
    );
    if (
      targetTable.status !== 'available' &&
      targetTable.status !== 'reserved'
    ) {
      throw new BadRequestException(
        `Target table is ${targetTable.status}, must be available or reserved`,
      );
    }
    ctx.target = { tableNumber: targetTable.tableNumber };
  }

  async onTransfer(
    tx: Prisma.TransactionClient,
    ctx: OrderTransferContext,
  ): Promise<void> {
    const { businessId, sourceTableId, targetTableId } = ctx;
    // Both tables move with the order, in its transaction (QA P1-2): the
    // source frees only when no other open order is left on it (a second
    // round stays, and keeps the session), and back to `reserved` under a
    // booking (P1-1); the target is seated as the order's table without
    // seating anyone's booking (P1-6).
    const sourceRelease = await releaseTableIfIdle(tx, {
      businessId,
      tableId: sourceTableId,
      exceptOrderIds: [ctx.order.id],
    });
    const targetSeat = await seatOrderAtTable(tx, {
      businessId,
      tableId: targetTableId,
      orderId: ctx.order.id,
      orderNumber: ctx.order.orderNumber,
      staffId: ctx.staffId,
      staffName: ctx.order.staffName ?? null,
      customerCount:
        Number(
          (ctx.order.customerInfo as { guestCount?: unknown } | null)
            ?.guestCount,
        ) || null,
    });
    ctx.audit = { sourceTableFreed: sourceRelease.released, targetSeat };
    ctx.afterCommit(() => {
      if (sourceRelease.released) {
        emitTableUpdated(
          this.eventEmitter,
          businessId,
          sourceTableId,
          sourceRelease.status,
          'session_ended',
        );
      }
      if (targetSeat !== 'already_occupied') {
        emitTableUpdated(
          this.eventEmitter,
          businessId,
          targetTableId,
          'occupied',
          seatedReason(targetSeat),
        );
      }
    });
  }

  async onMerge(
    tx: Prisma.TransactionClient,
    ctx: OrderMergeContext,
  ): Promise<void> {
    const tableId = ctx.source.tableId;
    if (!tableId) return;
    // The source's table, in the merge transaction (QA P1-2): freed only
    // when no open order is left on it. Two rounds on one table merged: the
    // target holds it and takes over the session.
    const release = await releaseTableIfIdle(tx, {
      businessId: ctx.businessId,
      tableId,
      exceptOrderIds: [ctx.source.id],
    });
    if (!release.released) return;
    ctx.afterCommit(() =>
      emitTableUpdated(
        this.eventEmitter,
        ctx.businessId,
        tableId,
        release.status,
        'session_ended',
      ),
    );
  }

  async beforeSplit(
    tx: Prisma.TransactionClient,
    ctx: OrderSplitContext,
  ): Promise<void> {
    const targetTable = await findSplitTarget(tx, ctx);
    if (
      targetTable.status !== 'available' &&
      targetTable.status !== 'reserved'
    ) {
      throw new BadRequestException(
        `Target table is ${targetTable.status}, must be available or reserved`,
      );
    }
    ctx.target = { tableNumber: targetTable.tableNumber };
    // Start the session on the target table once the split committed.
    ctx.afterCommit(async () => {
      if (!ctx.newOrder) return;
      await this.tables.startSession(
        ctx.businessId,
        ctx.targetTableId,
        {
          orderId: ctx.newOrder.id,
          orderNumber: ctx.newOrder.orderNumber,
          customerCount: 1,
        },
        ctx.staffId,
        ctx.staffName,
      );
    });
  }

  async onRecall(
    tx: Prisma.TransactionClient,
    ctx: OrderRecallContext,
  ): Promise<void> {
    const tableId = ctx.order.tableId;
    if (!tableId || ctx.order.orderType !== 'dine_in') return;
    // QA P1-5: the party is back at its table. A free (or reserved) table is
    // seated again for this order, so closing it frees it again; one someone
    // else took meanwhile is left to them.
    const table = await tx.table.findFirst({
      where: { id: tableId, businessId: ctx.businessId },
      select: { status: true },
    });
    let reseated: TableSeatOutcome | null = null;
    if (
      table?.status === TABLE_STATUSES.AVAILABLE ||
      table?.status === TABLE_STATUSES.RESERVED
    ) {
      reseated = await seatOrderAtTable(tx, {
        businessId: ctx.businessId,
        tableId,
        orderId: ctx.order.id,
        orderNumber: ctx.order.orderNumber,
        staffId: ctx.staffId,
        staffName: ctx.staffName,
      });
    }
    const seated =
      reseated && reseated !== 'already_occupied' ? reseated : null;
    ctx.table = {
      outcome: reseated,
      recallTable: seated ? 'reseated' : 'shared',
    };
    if (seated) {
      ctx.afterCommit(() =>
        emitTableUpdated(
          this.eventEmitter,
          ctx.businessId,
          tableId,
          TABLE_STATUSES.OCCUPIED,
          seatedReason(seated),
        ),
      );
    }
  }

  async onSettle(
    tx: Prisma.TransactionClient,
    ctx: OrderSettleContext,
  ): Promise<void> {
    const { businessId, order } = ctx;
    const tableId = order.tableId;
    if (!tableId) return;
    if (await TableOrderLifecycle.leavesTable(tx, ctx, tableId)) return;
    // One release rule for every path (QA P1-1): not while another open
    // order holds the table, and `reserved` again when a booking still holds
    // it today. Only within this tenant (ORD-11).
    const released = await releaseTableIfIdle(tx, {
      businessId,
      tableId,
      exceptOrderIds: [order.id],
    });
    if (!released.released) {
      ctx.table = { released: false, status: null };
      return;
    }
    ctx.table = { released: true, status: released.status };
    ctx.afterCommit(() =>
      emitTableUpdated(
        this.eventEmitter,
        businessId,
        tableId,
        released.status,
        'session_ended',
      ),
    );
  }

  /**
   * Whether closing or cancelling this order leaves its table as it is.
   * Not again for a recalled order: another party may be seated there by
   * now. CQ-23 (PD-14): a paid order that closed by itself never frees its
   * table: staff clear it ("Paid · Clear table"). A cancelled QR order
   * leaves the host's session (BE-OO-25).
   */
  private static async leavesTable(
    tx: Prisma.TransactionClient,
    ctx: OrderSettleContext,
    tableId: string,
  ): Promise<boolean> {
    if (ctx.trigger !== 'status') {
      return ctx.order.orderSource === 'customer_qr';
    }
    if (ctx.recalledBefore || ctx.settledClose === true) return true;
    return TableOrderLifecycle.qrCancelKeepsTable(tx, ctx, tableId);
  }

  /**
   * A cancelled QR order doesn't free a table the host seated (a reject, a
   * spam reject, an expiry, the customer's own cancel): the party is still
   * there (BE-OO-25). One whose accept seated the table (its session is
   * marked `qrSeated` and names it) frees it like any other.
   */
  private static async qrCancelKeepsTable(
    tx: Prisma.TransactionClient,
    ctx: OrderSettleContext,
    tableId: string,
  ): Promise<boolean> {
    if (ctx.status !== 'cancelled' || ctx.order.orderSource !== 'customer_qr') {
      return false;
    }
    return !(await TableOrderLifecycle.tableSeatedByQrAccept(
      tx,
      ctx.businessId,
      tableId,
      ctx.order.id,
    ));
  }

  /** The table session's QR PIN for a dine-in KOT, when PINs are on. */
  async kotExtras(ctx: OrderKotContext): Promise<OrderKotExtras> {
    const tableId = ctx.order.tableId;
    if (!tableId || ctx.order.orderType !== 'dine_in') return {};
    const business = await this.prisma.business.findUnique({
      where: { id: ctx.businessId },
      select: { settings: true },
    });
    const settings = business?.settings as {
      ordering?: { qrTablePin?: unknown };
    } | null;
    if (settings?.ordering?.qrTablePin !== true) return {};
    const tableQrPin = await ensureTableQrPin(
      this.prisma,
      ctx.businessId,
      tableId,
    );
    return tableQrPin ? { tableQrPin } : {};
  }

  /**
   * Whether this QR order's accept started the table's current session
   * (BE-OO-25): the session is marked `qrSeated` and names the order.
   */
  private static async tableSeatedByQrAccept(
    tx: Prisma.TransactionClient,
    businessId: string,
    tableId: string,
    orderId: string,
  ): Promise<boolean> {
    const table = await tx.table.findFirst({
      where: { id: tableId, businessId },
      select: { currentSession: true },
    });
    const session = table?.currentSession as {
      qrSeated?: unknown;
      orderId?: unknown;
    } | null;
    return session?.qrSeated === true && session.orderId === orderId;
  }

  private async seatBookingBestEffort(
    businessId: string,
    tableId: string,
  ): Promise<void> {
    await this.tables
      .seatReservationForTable(businessId, tableId)
      .catch((err: unknown) =>
        this.logger.warn(
          `Failed to auto-seat the reservation for table ${tableId}: ${err instanceof Error ? err.message : 'unknown error'}`,
        ),
      );
  }
}
