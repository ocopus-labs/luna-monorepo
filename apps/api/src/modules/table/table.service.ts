import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  CreateTableDto,
  UpdateTableDto,
  UpdateTableStatusDto,
  StartTableSessionDto,
  AddMaintenanceLogDto,
} from './dto';
import { Table, TableStatus, TABLE_STATUSES, TableSession } from './interfaces';
import { closedPaidOrderIds, openBillsPaid } from './table-session-paid';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import {
  ACCEPTED_OPEN_ORDER_STATUSES,
  ACTIVE_RESERVATION_STATUSES,
  HOLDING_RESERVATION_STATUSES,
  USER_ROLES,
  getRoleRank,
  isReservedTableNumber,
  SEATABLE_TABLE_STATUSES,
  boxOutsideCanvas,
  defaultTableSize,
  seatLayoutError,
  type TableSeatLayout,
  type TableUpdateReason,
} from '@ocopus/domain';
import { AuditLogService, businessToday } from 'src/lib/common';
import { openText } from 'src/lib/crypto';

/**
 * A table number that reads as a guest page word (`/<slug>/menu`) would
 * shadow that page in the table's short link (consumer-pages-plan v2 §5.3).
 */
function assertTableNumberAllowed(tableNumber: string): void {
  if (isReservedTableNumber(tableNumber)) {
    throw new BadRequestException({
      code: 'TABLE_NUMBER_RESERVED',
      message: `"${tableNumber}" is used by the guest pages. Pick another table number.`,
      details: { tableNumber },
    });
  }
}

/**
 * A table's included reservations with the guest contact decrypted and the
 * blind index dropped, as `ReservationService` returns them (PR-2). Never
 * ciphertext or an index on the wire.
 */
function openTableReservations<T>(table: T): T {
  const t = table as T & { reservations?: unknown };
  if (!Array.isArray(t.reservations)) return table;
  return {
    ...t,
    reservations: t.reservations.map((r: Record<string, unknown>) => {
      const {
        phoneIndex: _idx,
        trackingToken: _token,
        deviceHash: _device,
        endCustomerId: _account,
        ...rest
      } = r;
      return {
        ...rest,
        customerPhone: openText(r.customerPhone as string | null),
        customerEmail: openText(r.customerEmail as string | null),
      };
    }),
  };
}
import { emitFloorUpdated, emitTableUpdated } from 'src/lib/events';
import {
  currentSessionScope,
  tableReleaseStatus,
} from 'src/lib/tables/table-release.util';
import {
  assertSeatLayout,
  bumpLayoutVersion,
  defaultAreaId,
  ensureTableQrPin,
  findAreaOrFail,
  redactTableQr,
  sessionWithoutQrSecrets,
  floorLayoutInvalid,
  positionWithoutFloor,
  resolveTableAreaId,
  seatTodaysReservation,
  startTableSession,
  tableNotAvailable,
} from 'src/lib/tables';

/** Table fields that change how the floor plan looks. */
const GEOMETRY_FIELDS = [
  'position',
  'dimensions',
  'shape',
  'rotation',
  'seatLayout',
  'capacity',
  'areaId',
  'tableNumber',
  'displayName',
] as const;

function sameSize(
  a: { width?: unknown; height?: unknown } | null | undefined,
  b: { width: number; height: number },
): boolean {
  return a?.width === b.width && a?.height === b.height;
}

@Injectable()
export class TableService {
  private readonly logger = new Logger(TableService.name);

  constructor(
    private prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /** `table:updated` on the business room, after the write committed (BE-TBL-03). */
  private changed(
    businessId: string,
    tableId: string,
    status: string | null,
    reason: TableUpdateReason,
  ): void {
    emitTableUpdated(this.eventEmitter, businessId, tableId, status, reason);
  }

  /** `floor:updated` per area whose layout version a table write bumped. */
  private floorChanged(
    businessId: string,
    versions: Array<{ areaId: string; layoutVersion: number }>,
  ): void {
    for (const v of versions) {
      emitFloorUpdated(
        this.eventEmitter,
        businessId,
        v.areaId,
        v.layoutVersion,
        'table',
      );
    }
  }

  /** 400 when the table's unrotated box leaves its area's canvas. */
  private assertFitsArea(
    area: { width: number; height: number },
    box: { x: number; y: number; width: number; height: number },
    tableId?: string,
  ): void {
    const error = boxOutsideCanvas(box, area);
    if (error) {
      throw floorLayoutInvalid(
        `The table does not fit the floor area: ${error}`,
        tableId ? [tableId] : undefined,
      );
    }
  }

  async create(
    businessId: string,
    dto: CreateTableDto,
    userId: string,
  ): Promise<Table> {
    assertTableNumberAllowed(dto.tableNumber);
    // Check for duplicate table number
    const existing = await this.prisma.table.findUnique({
      where: {
        businessId_tableNumber: {
          businessId,
          tableNumber: dto.tableNumber,
        },
      },
    });

    if (existing) {
      throw new ConflictException(
        `Table with number ${dto.tableNumber} already exists`,
      );
    }

    const shape = dto.shape || 'square';
    assertSeatLayout(shape, dto.capacity, dto.seatLayout);
    // Absent dimensions get the default footprint for the shape and seats,
    // stored so the plan and the editor agree on it.
    const dimensions = {
      ...defaultTableSize(shape, dto.capacity),
      ...(dto.dimensions ?? {}),
    };

    const { table, layoutVersion } = await this.prisma.$transaction(
      async (tx) => {
        const areaId = await resolveTableAreaId(tx, businessId, {
          areaId: dto.areaId,
          floor: dto.position.floor,
        });
        const area = await findAreaOrFail(tx, businessId, areaId);
        this.assertFitsArea(area, {
          x: dto.position.x,
          y: dto.position.y,
          ...dimensions,
        });
        const created = await tx.table.create({
          data: {
            businessId,
            areaId,
            tableNumber: dto.tableNumber,
            displayName: dto.displayName,
            capacity: dto.capacity,
            position: positionWithoutFloor(dto.position) as object,
            shape,
            dimensions,
            rotation: dto.rotation ?? 0,
            seatLayout: dto.seatLayout
              ? ({ ...dto.seatLayout } as object)
              : Prisma.DbNull,
            status: TABLE_STATUSES.AVAILABLE,
            settings: dto.settings
              ? { ...dto.settings }
              : {
                  isReservable: true,
                  defaultTurnoverTime: 60,
                },
            maintenanceLog: [],
          },
        });
        return {
          table: created,
          layoutVersion: await bumpLayoutVersion(tx, businessId, areaId),
        };
      },
    );

    await this.auditLogService.create(
      businessId,
      userId,
      'CREATE',
      'table',
      table.id,
      {
        tableNumber: table.tableNumber,
      },
    );

    this.logger.log(
      `Table ${table.tableNumber} created for restaurant ${businessId}`,
    );
    this.changed(businessId, table.id, table.status, 'created');
    this.floorChanged(businessId, [
      { areaId: table.areaId as string, layoutVersion },
    ]);

    return table;
  }

  /**
   * Attach the table's running bill to every seated table's session (QA
   * P1-3): the balance due summed over every accepted open order on the
   * table (rounds, a bill a move or merge left there), not just the order
   * the session names, plus their live line count and how many bills.
   *
   * Resolved on read rather than denormalised onto `currentSession`: that
   * column is a snapshot written once when the table is seated, so a stored
   * total would be wrong as soon as anything is added or paid. One batched
   * query for the whole floor, then a Map merge. The table's running bill is
   * shown to STAFF on purpose (it is what the guest owes at that table);
   * business money totals never are.
   */
  private async attachLiveSessionTotals<
    T extends { id: string; currentSession: unknown },
  >(businessId: string, tables: T[]): Promise<T[]> {
    const seated = tables.filter((t) => t.currentSession).map((t) => t.id);
    if (seated.length === 0) return tables;

    const orders = await this.prisma.order.findMany({
      // Tenant-scoped, not just implied by the table ids.
      where: {
        businessId,
        tableId: { in: seated },
        deletedAt: null,
        status: { in: [...ACCEPTED_OPEN_ORDER_STATUSES] },
      },
      select: {
        id: true,
        tableId: true,
        balanceDue: true,
        items: true,
        createdAt: true,
      },
    });
    // Only the party seated now (`currentSessionScope`): a bill left open
    // from an earlier session stays on the till, not on this table's tile.
    const sessionOf = new Map(
      tables.map((t) => [t.id, t.currentSession as TableSession | null]),
    );
    const inSession = (o: (typeof orders)[number]) => {
      const s = o.tableId ? sessionOf.get(o.tableId) : null;
      const started = s?.startedAt ? new Date(s.startedAt) : null;
      if (!started || !Number.isFinite(started.getTime())) return true;
      return o.id === s?.orderId || o.createdAt.getTime() >= started.getTime();
    };

    const byTable = new Map<
      string,
      { due: number; items: number; orders: number }
    >();
    for (const order of orders) {
      if (!order.tableId || !inSession(order)) continue;
      const acc = byTable.get(order.tableId) ?? {
        due: 0,
        items: 0,
        orders: 0,
      };
      acc.due += Number(order.balanceDue) || 0;
      acc.items += Array.isArray(order.items)
        ? (order.items as Array<{ status?: unknown }>).filter(
            (i) => i?.status !== 'cancelled',
          ).length
        : 0;
      acc.orders += 1;
      byTable.set(order.tableId, acc);
    }

    // CQ-23 (PD-14): a session whose named order closed paid (it closed by
    // itself; the table stays until staff clear it).
    const closedPaid = await closedPaidOrderIds(
      this.prisma,
      businessId,
      tables.flatMap((t) => {
        const s = t.currentSession as TableSession | null;
        return s?.orderId && !byTable.has(t.id) ? [s.orderId] : [];
      }),
    );

    return tables.map((table) => {
      const session = table.currentSession as TableSession | null;
      if (!session) return table;
      const live = byTable.get(table.id);
      if (!live) {
        // Seated with no open bill. A session that names an order we can't
        // resolve keeps an explicit null (not 0): "we don't know" is a
        // different claim from "nothing owed".
        if (!session.orderId) return table;
        const paid = closedPaid.has(session.orderId);
        return {
          ...table,
          currentSession: {
            ...session,
            currentTotal: paid ? 0 : null,
            itemCount: 0,
            openOrderCount: 0,
            paid,
          },
        };
      }
      return {
        ...table,
        currentSession: {
          ...session,
          currentTotal: Math.round(live.due * 100) / 100,
          itemCount: live.items,
          openOrderCount: live.orders,
          paid: openBillsPaid(live),
        },
      };
    });
  }

  /** Every table with today's bookings and live session totals; `areaId` narrows to one floor area. */
  async findAll(businessId: string, opts: { areaId?: string } = {}) {
    // "Today" is the business's calendar day, not the server's UTC one (BE-DR-08).
    const today = await businessToday(this.prisma, businessId);
    const tables = await this.prisma.table.findMany({
      where: {
        businessId,
        ...(opts.areaId !== undefined && { areaId: opts.areaId }),
      },
      orderBy: { tableNumber: 'asc' },
      include: {
        reservations: {
          where: {
            businessId,
            reservationDate: today,
            status: { in: [...ACTIVE_RESERVATION_STATUSES] },
          },
          orderBy: { reservationTime: 'asc' },
        },
      },
    });

    return this.withFloorState(businessId, tables);
  }

  /**
   * The list rows' live state: the seated party's running bill, the QR
   * orders waiting (CQ-12) and today's bookings, with no session PIN or
   * device hashes past the service (BE-OO-26; the controllers also apply
   * the staff allow-list, `presentTable`).
   */
  private async withFloorState<
    T extends { id: string; currentSession: unknown },
  >(businessId: string, tables: T[]) {
    const [withTotals, waiting] = await Promise.all([
      this.attachLiveSessionTotals(businessId, tables),
      this.awaitingApprovalByTable(
        businessId,
        tables.map((t) => t.id),
      ),
    ]);
    return withTotals.map((t) =>
      redactTableQr(
        openTableReservations({
          ...t,
          awaitingApproval: waiting.get(t.id) ?? 0,
        }),
      ),
    );
  }

  /**
   * CQ-12: QR orders waiting for staff to accept, per table. Such an order
   * doesn't seat the table (that happens on accept), so without this the
   * floor shows a table with a guest's order waiting as free. A count only:
   * no amounts, so STAFF see it too. One grouped, tenant-scoped query for
   * the floor, on the same poll and `order:created` refresh as the tables.
   */
  private async awaitingApprovalByTable(
    businessId: string,
    tableIds: string[],
  ): Promise<Map<string, number>> {
    if (tableIds.length === 0) return new Map();
    const rows = await this.prisma.order.groupBy({
      by: ['tableId'],
      where: {
        businessId,
        tableId: { in: tableIds },
        deletedAt: null,
        status: 'pending_approval',
      },
      _count: { _all: true },
    });
    return new Map(
      rows.flatMap((r) => (r.tableId ? [[r.tableId, r._count._all]] : [])),
    );
  }

  async findById(businessId: string, id: string): Promise<Table | null> {
    const table = await this.prisma.table.findFirst({
      where: { id, businessId },
    });
    // BE-OO-26: no session PIN or device hashes past the service; the
    // controllers also apply the staff allow-list (`presentTable`).
    return table ? redactTableQr(table) : null;
  }

  async findByIdOrFail(businessId: string, id: string): Promise<Table> {
    const table = await this.findById(businessId, id);
    if (!table) {
      throw new NotFoundException(`Table with ID ${id} not found`);
    }
    return table;
  }

  /**
   * BE-OO-26: the current session's QR PIN (generated when missing), and
   * whether the business asks diners for it. `pin` is null for a table that
   * isn't seated.
   */
  async getQrPin(
    businessId: string,
    id: string,
  ): Promise<{ pin: string | null; required: boolean }> {
    await this.findByIdOrFail(businessId, id);
    const pin = await ensureTableQrPin(this.prisma, businessId, id);
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });
    const settings = business?.settings as {
      ordering?: { qrTablePin?: unknown };
    } | null;
    return { pin, required: settings?.ordering?.qrTablePin === true };
  }

  /** BE-OO-29: clear `qrPausedAt` (MANAGER+), audited. Idempotent. */
  async resumeQrOrdering(
    businessId: string,
    id: string,
    userId: string,
  ): Promise<Table> {
    const table = await this.findByIdOrFail(businessId, id);
    if (!table.qrPausedAt) return table;
    await this.prisma.table.updateMany({
      where: { id, businessId },
      data: { qrPausedAt: null },
    });
    await this.auditLogService.create(
      businessId,
      userId,
      'QR_RESUME',
      'table',
      id,
      { pausedAt: table.qrPausedAt.toISOString() },
    );
    this.changed(businessId, id, table.status, 'qr');
    return this.findByIdOrFail(businessId, id);
  }

  async findByTableNumber(
    businessId: string,
    tableNumber: string,
  ): Promise<Table | null> {
    return this.prisma.table.findUnique({
      where: {
        businessId_tableNumber: { businessId, tableNumber },
      },
    });
  }

  async findByStatus(
    businessId: string,
    status: TableStatus,
  ): Promise<Table[]> {
    const tables = await this.prisma.table.findMany({
      where: { businessId, status },
      orderBy: { tableNumber: 'asc' },
    });

    // Filtering to `occupied` is exactly the billing sweep, so this path needs
    // totals at least as much as the unfiltered one.
    return this.withFloorState(businessId, tables);
  }

  async update(
    businessId: string,
    id: string,
    dto: UpdateTableDto,
    userId: string,
  ): Promise<Table> {
    const existing = await this.findByIdOrFail(businessId, id);

    // Check for duplicate table number if being changed
    if (dto.tableNumber && dto.tableNumber !== existing.tableNumber) {
      assertTableNumberAllowed(dto.tableNumber);
      const duplicate = await this.findByTableNumber(
        businessId,
        dto.tableNumber,
      );
      if (duplicate) {
        throw new ConflictException(
          `Table with number ${dto.tableNumber} already exists`,
        );
      }
    }

    const updateData: Record<string, unknown> = {};

    if (dto.tableNumber) updateData.tableNumber = dto.tableNumber;
    if (dto.displayName) updateData.displayName = dto.displayName;
    if (dto.capacity !== undefined) updateData.capacity = dto.capacity;
    if (dto.shape) updateData.shape = dto.shape;
    if (dto.rotation !== undefined) updateData.rotation = dto.rotation;
    // Status is not editable here: it has its own action with the session
    // rules (`PATCH …/status`, TBL-FR-11).
    if (dto.settings) {
      const currentSettings = existing.settings as Record<string, unknown>;
      updateData.settings = { ...currentSettings, ...dto.settings };
    }

    const shape = dto.shape ?? existing.shape;
    const capacity = dto.capacity ?? existing.capacity;
    const reshaped = shape !== existing.shape || capacity !== existing.capacity;

    // Partial position: merge onto the stored one (`floor` now lives on the
    // area, so it is never stored).
    const position = {
      ...positionWithoutFloor(existing.position),
      ...positionWithoutFloor(dto.position ?? {}),
    } as { x?: number; y?: number } & Record<string, unknown>;
    if (dto.position) updateData.position = position;

    // Dimensions: a partial update merges; a reshape with no new size
    // re-derives the footprint unless the owner had resized it by hand.
    const stored = existing.dimensions as {
      width?: number;
      height?: number;
    } | null;
    const oldDefault = defaultTableSize(existing.shape, existing.capacity);
    let dimensions = { ...oldDefault, ...(stored ?? {}) } as {
      width: number;
      height: number;
    };
    if (dto.dimensions) {
      dimensions = { ...dimensions, ...dto.dimensions };
      updateData.dimensions = dimensions;
    } else if (reshaped && (!stored || sameSize(stored, oldDefault))) {
      dimensions = defaultTableSize(shape, capacity);
      updateData.dimensions = dimensions;
    }

    // Seat layout: an explicit one must match; a reshape drops a stored one
    // that no longer fits, so the default for the new shape applies.
    if (dto.seatLayout !== undefined) {
      assertSeatLayout(shape, capacity, dto.seatLayout, id);
      updateData.seatLayout = dto.seatLayout
        ? ({ ...dto.seatLayout } as object)
        : Prisma.DbNull;
    } else if (
      reshaped &&
      existing.seatLayout &&
      seatLayoutError(
        shape,
        capacity,
        existing.seatLayout as unknown as TableSeatLayout,
      )
    ) {
      updateData.seatLayout = Prisma.DbNull;
    }

    const geometryChanged = GEOMETRY_FIELDS.some(
      (field) => dto[field] !== undefined,
    );

    const { table, versions } = await this.prisma.$transaction(async (tx) => {
      let areaId = existing.areaId;
      if (dto.areaId !== undefined || dto.position?.floor) {
        areaId = await resolveTableAreaId(tx, businessId, {
          areaId: dto.areaId,
          floor: dto.position?.floor,
        });
        updateData.areaId = areaId;
      } else if (!areaId && geometryChanged) {
        areaId = await defaultAreaId(tx, businessId);
        updateData.areaId = areaId;
      }

      const moved =
        dto.position !== undefined ||
        updateData.dimensions !== undefined ||
        updateData.areaId !== undefined;
      if (moved && areaId) {
        const area = await findAreaOrFail(tx, businessId, areaId);
        this.assertFitsArea(
          area,
          {
            x: Number(position.x ?? 0),
            y: Number(position.y ?? 0),
            ...dimensions,
          },
          id,
        );
      }

      const updated = await tx.table.update({
        where: { id, businessId },
        data: updateData,
      });

      const bumped: Array<{ areaId: string; layoutVersion: number }> = [];
      if (geometryChanged) {
        const areaIds = new Set(
          [existing.areaId, updated.areaId].filter((x): x is string => !!x),
        );
        for (const areaToBump of areaIds) {
          bumped.push({
            areaId: areaToBump,
            layoutVersion: await bumpLayoutVersion(
              tx,
              businessId,
              areaToBump,
            ),
          });
        }
      }
      return { table: updated, versions: bumped };
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'table',
      id,
      {
        updatedFields: Object.keys(dto),
      },
    );
    this.changed(businessId, id, table.status, 'updated');
    this.floorChanged(businessId, versions);

    return table;
  }

  /**
   * The current party's accepted open bills with money due (QA P1-4), and
   * the rule for leaving them: only a MANAGER or above frees a table under
   * an unpaid bill (403 `TABLE_SESSION_UNPAID_REQUIRES_MANAGER` below that).
   * Shared by ending the session and by the status route, so neither can
   * free it behind the other's back.
   */
  private async assertMayLeaveUnpaid(
    businessId: string,
    table: { id: string; currentSession: unknown },
    role: string | null | undefined,
  ) {
    const scope = currentSessionScope(table.currentSession);
    const unpaid = await this.prisma.order.findMany({
      where: {
        businessId,
        tableId: table.id,
        deletedAt: null,
        status: { in: [...ACCEPTED_OPEN_ORDER_STATUSES] },
        balanceDue: { gt: 0 },
        ...(scope && { AND: [scope] }),
      },
      select: { id: true, orderNumber: true, dailyNumber: true },
      orderBy: { createdAt: 'asc' },
    });
    if (
      unpaid.length > 0 &&
      getRoleRank(role ?? '') < getRoleRank(USER_ROLES.MANAGER)
    ) {
      throw new ForbiddenException({
        code: 'TABLE_SESSION_UNPAID_REQUIRES_MANAGER',
        message:
          'This table has an unpaid bill. Take the payment first, or ask a manager to end the session.',
        details: { unpaidOrderCount: unpaid.length },
      });
    }
    return unpaid;
  }

  async updateStatus(
    businessId: string,
    id: string,
    dto: UpdateTableStatusDto,
    userId: string,
    role?: string | null,
  ): Promise<Table> {
    const table = await this.findByIdOrFail(businessId, id);

    // Leaving `occupied` ends the session; nothing else carries one.
    const clearSession =
      table.status === TABLE_STATUSES.OCCUPIED &&
      dto.status !== TABLE_STATUSES.OCCUPIED;
    // QA P1-4: not a way round the unpaid rule of ending a session. A
    // manager setting the status is the confirmation; STAFF are refused.
    // (`role` is absent only for internal callers.)
    const unpaid =
      clearSession && role !== undefined
        ? await this.assertMayLeaveUnpaid(businessId, table, role)
        : [];

    // Conditional on the status just read: a concurrent seat or free on
    // another device wins and this one gets a 409 to refetch.
    const written = await this.prisma.table.updateMany({
      where: { id, businessId, status: table.status },
      data: {
        status: dto.status,
        ...(clearSession && { currentSession: Prisma.DbNull }),
      },
    });
    if (written.count !== 1) {
      const now = await this.findByIdOrFail(businessId, id);
      throw tableNotAvailable(now.status);
    }

    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE_STATUS',
      'table',
      id,
      {
        previousStatus: table.status,
        newStatus: dto.status,
        notes: dto.notes,
        ...(unpaid.length > 0 && {
          endedWithUnpaidOrders: unpaid.map((o) => o.orderNumber),
        }),
      },
    );
    this.changed(businessId, id, dto.status, 'status');

    return this.findByIdOrFail(businessId, id);
  }

  /**
   * `POST …/tables/:id/session/start`. The order is optional (BE-TBL-06): a
   * party can be seated before anyone orders, and the first dine-in order
   * created for the table then attaches to this session (`seatOrderAtTable`).
   * A reserved table seats today's booking in the same transaction and links
   * it on the session.
   */
  async startSession(
    businessId: string,
    id: string,
    dto: StartTableSessionDto,
    userId: string,
    userName: string,
  ): Promise<Table> {
    const today = await businessToday(this.prisma, businessId);

    const { previousStatus, reservationId } = await this.prisma.$transaction(
      async (tx) => {
        const started = await startTableSession(tx, {
          businessId,
          tableId: id,
          allowed: SEATABLE_TABLE_STATUSES.reservation,
          seed: {
            source: 'manual',
            staffId: userId,
            staffName: userName,
            orderId: dto.orderId,
            orderNumber: dto.orderNumber,
            customerCount: dto.customerCount,
          },
        });
        let seatedReservation: string | null = null;
        if (started.previousStatus === TABLE_STATUSES.RESERVED) {
          seatedReservation = await seatTodaysReservation(tx, {
            businessId,
            tableId: id,
            today,
          });
          if (seatedReservation) {
            await tx.table.updateMany({
              where: { id, businessId },
              data: {
                currentSession: {
                  ...started.session,
                  reservationId: seatedReservation,
                } as Prisma.InputJsonValue,
              },
            });
          }
        }
        return {
          previousStatus: started.previousStatus,
          reservationId: seatedReservation,
        };
      },
    );

    await this.auditLogService.create(
      businessId,
      userId,
      'START_SESSION',
      'table',
      id,
      {
        orderId: dto.orderId ?? null,
        orderNumber: dto.orderNumber ?? null,
        previousStatus,
        reservationId,
      },
    );
    this.changed(businessId, id, TABLE_STATUSES.OCCUPIED, 'session_started');

    return this.findByIdOrFail(businessId, id);
  }

  /**
   * Mark today's pending/confirmed reservation for this table seated. Used
   * after an order seated a reserved table in its own transaction (BE-POS-02).
   */
  async seatReservationForTable(
    businessId: string,
    tableId: string,
  ): Promise<void> {
    const today = await businessToday(this.prisma, businessId);
    await this.prisma.$transaction(async (tx) => {
      const reservationId = await seatTodaysReservation(tx, {
        businessId,
        tableId,
        today,
      });
      if (!reservationId) return;
      // Link the booking on the session the order just started.
      const table = await tx.table.findFirst({
        where: { id: tableId, businessId },
        select: { status: true, currentSession: true },
      });
      const session = table?.currentSession as Record<string, unknown> | null;
      if (table?.status === TABLE_STATUSES.OCCUPIED && session) {
        await tx.table.updateMany({
          where: { id: tableId, businessId, status: TABLE_STATUSES.OCCUPIED },
          data: {
            currentSession: {
              ...session,
              reservationId,
            } as Prisma.InputJsonValue,
          },
        });
      }
    });
  }

  /**
   * Staff end a party's time at the table. QA P1-4: while an accepted open
   * order on the table still has money due, only a MANAGER or above may end
   * it (`confirmUnpaid`, audited with the bills left open), so a table can't
   * be freed under an unpaid bill from the API either. QA P1-1: the table
   * goes back to `reserved` when a booking still holds it today.
   */
  async endSession(
    businessId: string,
    id: string,
    userId: string,
    opts: { role?: string | null; confirmUnpaid?: boolean } = {},
  ): Promise<Table> {
    const table = await this.findByIdOrFail(businessId, id);

    const unpaid = await this.assertMayLeaveUnpaid(
      businessId,
      table,
      opts.role,
    );
    if (unpaid.length > 0) {
      if (!opts.confirmUnpaid) {
        throw new ConflictException({
          code: 'TABLE_SESSION_UNPAID',
          message:
            'This table has an unpaid bill. End the session anyway? The bill stays open on the till.',
          details: {
            unpaidOrders: unpaid.map((o) => ({
              id: o.id,
              orderNumber: o.orderNumber,
              dailyNumber: o.dailyNumber,
            })),
          },
        });
      }
    }

    // Idempotent: if table is already available with no session, just return it
    if (table.status === TABLE_STATUSES.AVAILABLE && !table.currentSession) {
      this.logger.log(
        `Table ${table.tableNumber} already available, skipping endSession`,
      );
      return table;
    }

    const currentSession = table.currentSession as Record<
      string,
      unknown
    > | null;

    // The shared release rule (QA P1-1): `reserved` while a booking still
    // holds it today.
    const newStatus = await tableReleaseStatus(this.prisma, businessId, id);

    const updatedTable = await this.prisma.table.update({
      where: { id, businessId },
      data: {
        status: newStatus,
        currentSession: Prisma.DbNull,
      },
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'END_SESSION',
      'table',
      id,
      // The QR PIN and device hashes don't belong in the audit log.
      {
        previousSession: sessionWithoutQrSecrets(currentSession),
        ...(unpaid.length > 0 && {
          endedWithUnpaidOrders: unpaid.map((o) => o.orderNumber),
        }),
      },
    );

    this.logger.log(
      `Session ended on table ${table.tableNumber}, status set to ${newStatus}`,
    );
    this.changed(businessId, id, newStatus, 'session_ended');

    return updatedTable;
  }

  async addMaintenanceLog(
    businessId: string,
    id: string,
    dto: AddMaintenanceLogDto,
    userId: string,
    userName: string,
  ): Promise<Table> {
    const table = await this.findByIdOrFail(businessId, id);

    const existingLog = (table.maintenanceLog || []) as object[];

    const newLog = {
      action: dto.action,
      notes: dto.notes,
      performedBy: userName,
      performedAt: new Date().toISOString(),
    };

    const updatedTable = await this.prisma.table.update({
      where: { id, businessId },
      data: {
        maintenanceLog: [...existingLog, newLog] as object[],
        status: TABLE_STATUSES.MAINTENANCE,
      },
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'MAINTENANCE',
      'table',
      id,
      { action: dto.action },
    );
    this.changed(businessId, id, TABLE_STATUSES.MAINTENANCE, 'maintenance');

    return updatedTable;
  }

  async delete(
    businessId: string,
    id: string,
    userId: string,
  ): Promise<void> {
    const table = await this.findByIdOrFail(businessId, id);

    if (table.status === TABLE_STATUSES.OCCUPIED) {
      throw new BadRequestException(
        'Cannot delete an occupied table. End the session first.',
      );
    }

    // Check for active orders on this table
    const activeOrders = await this.prisma.order.count({
      where: {
        businessId,
        tableId: id,
        status: { in: ['active', 'pending'] },
      },
    });

    if (activeOrders > 0) {
      throw new BadRequestException('Cannot delete table with active orders');
    }

    const versions = await this.prisma.$transaction(async (tx) => {
      await tx.table.delete({ where: { id, businessId } });
      if (!table.areaId) return [];
      return [
        {
          areaId: table.areaId,
          layoutVersion: await bumpLayoutVersion(
            tx,
            businessId,
            table.areaId,
          ),
        },
      ];
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'DELETE',
      'table',
      id,
      {
        tableNumber: table.tableNumber,
      },
    );

    this.logger.log(
      `Table ${table.tableNumber} deleted from restaurant ${businessId}`,
    );
    this.changed(businessId, id, null, 'deleted');
    this.floorChanged(businessId, versions);
  }

  async getTableStats(businessId: string): Promise<{
    total: number;
    available: number;
    occupied: number;
    reserved: number;
    maintenance: number;
    outOfService: number;
    totalCapacity: number;
    occupiedCapacity: number;
  }> {
    const tables = await this.findAll(businessId);

    const stats = {
      total: tables.length,
      available: 0,
      occupied: 0,
      reserved: 0,
      maintenance: 0,
      outOfService: 0,
      totalCapacity: 0,
      occupiedCapacity: 0,
    };

    for (const table of tables) {
      stats.totalCapacity += table.capacity;

      switch (table.status) {
        case TABLE_STATUSES.AVAILABLE:
          stats.available++;
          break;
        case TABLE_STATUSES.OCCUPIED:
          stats.occupied++;
          stats.occupiedCapacity += table.capacity;
          break;
        case TABLE_STATUSES.RESERVED:
          stats.reserved++;
          break;
        case TABLE_STATUSES.MAINTENANCE:
          stats.maintenance++;
          break;
        case TABLE_STATUSES.OUT_OF_SERVICE:
          stats.outOfService++;
          break;
      }
    }

    return stats;
  }

  /**
   * Bulk create tables for onboarding wizard.
   * Creates tables T1 through TN with auto grid positions (4 columns).
   */
  async bulkCreate(
    businessId: string,
    userId: string,
    count: number,
    defaultCapacity: number = 4,
  ): Promise<Table[]> {
    if (count < 1 || count > 50) {
      throw new BadRequestException('Table count must be between 1 and 50');
    }

    // A grid of default-size squares (4 columns) in the business's first
    // area; the canvas grows to hold them.
    const columns = 4;
    const size = defaultTableSize('square', defaultCapacity);
    const pitch = size.width + 40;
    const { tables, areaId, numbers, layoutVersion } =
      await this.prisma.$transaction(async (tx) => {
        const areaId = await defaultAreaId(tx, businessId);
        const area = await findAreaOrFail(tx, businessId, areaId);
        // QA P3-7: number after the highest `T<n>` already used, skipping any
        // taken name (a renamed or deleted table left a gap, so counting rows
        // clashed with the unique table number).
        const taken = await tx.table.findMany({
          where: { businessId },
          select: { tableNumber: true },
        });
        const numbers = nextTableNumbers(
          taken.map((t) => t.tableNumber),
          count,
        );
        const created: Table[] = [];
        let maxX = 0;
        let maxY = 0;
        for (let i = 0; i < count; i++) {
          const tableNumber = numbers[i]!;
          const x = (i % columns) * pitch + 80;
          const y = Math.floor(i / columns) * pitch + 80;
          maxX = Math.max(maxX, x + size.width);
          maxY = Math.max(maxY, y + size.height);
          created.push(
            await tx.table.create({
              data: {
                businessId,
                areaId,
                tableNumber,
                displayName: tableNumber,
                capacity: defaultCapacity,
                position: { x, y },
                shape: 'square',
                dimensions: size,
                status: TABLE_STATUSES.AVAILABLE,
                settings: {
                  isReservable: true,
                  defaultTurnoverTime: 60,
                },
                maintenanceLog: [],
              },
            }),
          );
        }
        if (maxX + 40 > area.width || maxY + 40 > area.height) {
          await tx.floorArea.update({
            where: { id: areaId, businessId },
            data: {
              width: Math.max(area.width, maxX + 40),
              height: Math.max(area.height, maxY + 40),
            },
          });
        }
        return {
          tables: created,
          areaId,
          numbers,
          layoutVersion: await bumpLayoutVersion(tx, businessId, areaId),
        };
      });
    for (const t of tables) {
      this.changed(businessId, t.id, t.status, 'created');
    }

    await this.auditLogService.create(
      businessId,
      userId,
      'BULK_CREATE',
      'table',
      businessId,
      { count, tableNumbers: numbers },
    );
    this.floorChanged(businessId, [{ areaId, layoutVersion }]);

    this.logger.log(
      `Bulk created ${count} tables (${numbers[0]}-${numbers[numbers.length - 1]}) for restaurant ${businessId}`,
    );

    return tables;
  }
}

/**
 * QA P3-7: `count` new table numbers `T<n>`, continuing after the highest
 * `T<n>` in use (case-insensitive) and never repeating a taken name.
 */
export function nextTableNumbers(
  taken: readonly string[],
  count: number,
): string[] {
  const used = new Set(taken.map((t) => t.trim().toUpperCase()));
  let n = 0;
  for (const t of used) {
    const m = /^T(\d{1,6})$/.exec(t);
    if (m) n = Math.max(n, Number(m[1]));
  }
  const out: string[] = [];
  while (out.length < count) {
    n += 1;
    const name = `T${n}`;
    if (!used.has(name)) out.push(name);
  }
  return out;
}
