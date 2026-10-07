import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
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
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import {
  ACTIVE_RESERVATION_STATUSES,
  HOLDING_RESERVATION_STATUSES,
  SEATABLE_TABLE_STATUSES,
  type TableUpdateReason,
} from '@ocopus/domain';
import { AuditLogService, businessToday } from 'src/lib/common';
import { emitTableUpdated } from 'src/lib/events';
import {
  seatTodaysReservation,
  startTableSession,
  tableNotAvailable,
} from 'src/lib/tables';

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
    restaurantId: string,
    tableId: string,
    status: string | null,
    reason: TableUpdateReason,
  ): void {
    emitTableUpdated(this.eventEmitter, restaurantId, tableId, status, reason);
  }

  async create(
    restaurantId: string,
    dto: CreateTableDto,
    userId: string,
  ): Promise<Table> {
    // Check for duplicate table number
    const existing = await this.prisma.table.findUnique({
      where: {
        restaurantId_tableNumber: {
          restaurantId,
          tableNumber: dto.tableNumber,
        },
      },
    });

    if (existing) {
      throw new ConflictException(
        `Table with number ${dto.tableNumber} already exists`,
      );
    }

    const table = await this.prisma.table.create({
      data: {
        restaurantId,
        tableNumber: dto.tableNumber,
        displayName: dto.displayName,
        capacity: dto.capacity,
        position: { ...dto.position },
        shape: dto.shape || 'square',
        dimensions: dto.dimensions ? { ...dto.dimensions } : null,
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

    await this.auditLogService.create(
      restaurantId,
      userId,
      'CREATE',
      'table',
      table.id,
      {
        tableNumber: table.tableNumber,
      },
    );

    this.logger.log(
      `Table ${table.tableNumber} created for restaurant ${restaurantId}`,
    );
    this.changed(restaurantId, table.id, table.status, 'created');

    return table;
  }

  /**
   * Attach the live order total to every occupied table's session.
   *
   * Resolved on read rather than denormalised onto `currentSession`: that column
   * is a snapshot written once when the table is seated, so a stored total would
   * be wrong as soon as anything is added to the order.
   *
   * One batched query for the whole floor, then a Map-based merge — O(n + m)
   * rather than a query per table. A Set collects the ids first because two
   * tables can be merged onto a single bill, and that must not be fetched twice.
   */
  private async attachLiveSessionTotals<T extends { currentSession: unknown }>(
    restaurantId: string,
    tables: T[],
  ): Promise<T[]> {
    const orderIds = new Set<string>();
    for (const table of tables) {
      const session = table.currentSession as TableSession | null;
      if (session?.orderId) orderIds.add(session.orderId);
    }

    if (orderIds.size === 0) return tables;

    const orders = await this.prisma.order.findMany({
      // restaurantId is required here, not just implied by the table scope —
      // an orderId lifted out of a JSON column is untrusted input.
      where: { id: { in: [...orderIds] }, restaurantId },
      select: { id: true, pricing: true, items: true },
    });

    const orderById = new Map(orders.map((order) => [order.id, order]));

    return tables.map((table) => {
      const session = table.currentSession as TableSession | null;
      if (!session?.orderId) return table;

      const order = orderById.get(session.orderId);
      const pricing = order?.pricing as { total?: unknown } | null | undefined;
      const total = pricing?.total;

      return {
        ...table,
        currentSession: {
          ...session,
          // Explicit null (not 0) when unresolvable — 0 reads as "nothing owed",
          // which is a materially different claim from "we don't know".
          currentTotal: typeof total === 'number' ? total : null,
          itemCount: Array.isArray(order?.items) ? order.items.length : 0,
        },
      };
    });
  }

  async findAll(restaurantId: string) {
    // "Today" is the business's calendar day, not the server's UTC one (BE-DR-08).
    const today = await businessToday(this.prisma, restaurantId);
    const tables = await this.prisma.table.findMany({
      where: { restaurantId },
      orderBy: { tableNumber: 'asc' },
      include: {
        reservations: {
          where: {
            restaurantId,
            reservationDate: today,
            status: { in: [...ACTIVE_RESERVATION_STATUSES] },
          },
          orderBy: { reservationTime: 'asc' },
        },
      },
    });

    return this.attachLiveSessionTotals(restaurantId, tables);
  }

  async findById(restaurantId: string, id: string): Promise<Table | null> {
    return this.prisma.table.findFirst({
      where: { id, restaurantId },
    });
  }

  async findByIdOrFail(restaurantId: string, id: string): Promise<Table> {
    const table = await this.findById(restaurantId, id);
    if (!table) {
      throw new NotFoundException(`Table with ID ${id} not found`);
    }
    return table;
  }

  async findByTableNumber(
    restaurantId: string,
    tableNumber: string,
  ): Promise<Table | null> {
    return this.prisma.table.findUnique({
      where: {
        restaurantId_tableNumber: { restaurantId, tableNumber },
      },
    });
  }

  async findByStatus(
    restaurantId: string,
    status: TableStatus,
  ): Promise<Table[]> {
    const tables = await this.prisma.table.findMany({
      where: { restaurantId, status },
      orderBy: { tableNumber: 'asc' },
    });

    // Filtering to `occupied` is exactly the billing sweep, so this path needs
    // totals at least as much as the unfiltered one.
    return this.attachLiveSessionTotals(restaurantId, tables);
  }

  async update(
    restaurantId: string,
    id: string,
    dto: UpdateTableDto,
    userId: string,
  ): Promise<Table> {
    const existing = await this.findByIdOrFail(restaurantId, id);

    // Check for duplicate table number if being changed
    if (dto.tableNumber && dto.tableNumber !== existing.tableNumber) {
      const duplicate = await this.findByTableNumber(
        restaurantId,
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
    if (dto.position) updateData.position = dto.position;
    if (dto.shape) updateData.shape = dto.shape;
    if (dto.dimensions !== undefined) updateData.dimensions = dto.dimensions;
    // Status is not editable here: it has its own action with the session
    // rules (`PATCH …/status`, TBL-FR-11).
    if (dto.settings) {
      const currentSettings = existing.settings as Record<string, unknown>;
      updateData.settings = { ...currentSettings, ...dto.settings };
    }

    const table = await this.prisma.table.update({
      where: { id, restaurantId },
      data: updateData,
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'UPDATE',
      'table',
      id,
      {
        updatedFields: Object.keys(dto),
      },
    );
    this.changed(restaurantId, id, table.status, 'updated');

    return table;
  }

  async updateStatus(
    restaurantId: string,
    id: string,
    dto: UpdateTableStatusDto,
    userId: string,
  ): Promise<Table> {
    const table = await this.findByIdOrFail(restaurantId, id);

    // Leaving `occupied` ends the session; nothing else carries one.
    const clearSession =
      table.status === TABLE_STATUSES.OCCUPIED &&
      dto.status !== TABLE_STATUSES.OCCUPIED;

    // Conditional on the status just read: a concurrent seat or free on
    // another device wins and this one gets a 409 to refetch.
    const written = await this.prisma.table.updateMany({
      where: { id, restaurantId, status: table.status },
      data: {
        status: dto.status,
        ...(clearSession && { currentSession: Prisma.DbNull }),
      },
    });
    if (written.count !== 1) {
      const now = await this.findByIdOrFail(restaurantId, id);
      throw tableNotAvailable(now.status);
    }

    await this.auditLogService.create(
      restaurantId,
      userId,
      'UPDATE_STATUS',
      'table',
      id,
      { previousStatus: table.status, newStatus: dto.status, notes: dto.notes },
    );
    this.changed(restaurantId, id, dto.status, 'status');

    return this.findByIdOrFail(restaurantId, id);
  }

  /**
   * `POST …/tables/:id/session/start`. The order is optional (BE-TBL-06): a
   * party can be seated before anyone orders, and the first dine-in order
   * created for the table then attaches to this session (`seatOrderAtTable`).
   * A reserved table seats today's booking in the same transaction and links
   * it on the session.
   */
  async startSession(
    restaurantId: string,
    id: string,
    dto: StartTableSessionDto,
    userId: string,
    userName: string,
  ): Promise<Table> {
    const today = await businessToday(this.prisma, restaurantId);

    const { previousStatus, reservationId } = await this.prisma.$transaction(
      async (tx) => {
        const started = await startTableSession(tx, {
          restaurantId,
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
            restaurantId,
            tableId: id,
            today,
          });
          if (seatedReservation) {
            await tx.table.updateMany({
              where: { id, restaurantId },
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
      restaurantId,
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
    this.changed(restaurantId, id, TABLE_STATUSES.OCCUPIED, 'session_started');

    return this.findByIdOrFail(restaurantId, id);
  }

  /**
   * Mark today's pending/confirmed reservation for this table seated. Used
   * after an order seated a reserved table in its own transaction (BE-POS-02).
   */
  async seatReservationForTable(
    restaurantId: string,
    tableId: string,
  ): Promise<void> {
    const today = await businessToday(this.prisma, restaurantId);
    await this.prisma.$transaction(async (tx) => {
      const reservationId = await seatTodaysReservation(tx, {
        restaurantId,
        tableId,
        today,
      });
      if (!reservationId) return;
      // Link the booking on the session the order just started.
      const table = await tx.table.findFirst({
        where: { id: tableId, restaurantId },
        select: { status: true, currentSession: true },
      });
      const session = table?.currentSession as Record<string, unknown> | null;
      if (table?.status === TABLE_STATUSES.OCCUPIED && session) {
        await tx.table.updateMany({
          where: { id: tableId, restaurantId, status: TABLE_STATUSES.OCCUPIED },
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

  async endSession(
    restaurantId: string,
    id: string,
    userId: string,
  ): Promise<Table> {
    const table = await this.findByIdOrFail(restaurantId, id);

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

    // Check if there are more active reservations today — if so, revert to 'reserved'
    const today = await businessToday(this.prisma, restaurantId);
    const activeReservations = await this.prisma.reservation.count({
      where: {
        restaurantId,
        tableId: id,
        reservationDate: today,
        status: { in: [...HOLDING_RESERVATION_STATUSES] },
      },
    });

    const newStatus =
      activeReservations > 0
        ? TABLE_STATUSES.RESERVED
        : TABLE_STATUSES.AVAILABLE;

    const updatedTable = await this.prisma.table.update({
      where: { id, restaurantId },
      data: {
        status: newStatus,
        currentSession: Prisma.DbNull,
      },
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'END_SESSION',
      'table',
      id,
      { previousSession: currentSession },
    );

    this.logger.log(
      `Session ended on table ${table.tableNumber}, status set to ${newStatus}`,
    );
    this.changed(restaurantId, id, newStatus, 'session_ended');

    return updatedTable;
  }

  async addMaintenanceLog(
    restaurantId: string,
    id: string,
    dto: AddMaintenanceLogDto,
    userId: string,
    userName: string,
  ): Promise<Table> {
    const table = await this.findByIdOrFail(restaurantId, id);

    const existingLog = (table.maintenanceLog || []) as object[];

    const newLog = {
      action: dto.action,
      notes: dto.notes,
      performedBy: userName,
      performedAt: new Date().toISOString(),
    };

    const updatedTable = await this.prisma.table.update({
      where: { id, restaurantId },
      data: {
        maintenanceLog: [...existingLog, newLog] as object[],
        status: TABLE_STATUSES.MAINTENANCE,
      },
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'MAINTENANCE',
      'table',
      id,
      { action: dto.action },
    );
    this.changed(restaurantId, id, TABLE_STATUSES.MAINTENANCE, 'maintenance');

    return updatedTable;
  }

  async delete(
    restaurantId: string,
    id: string,
    userId: string,
  ): Promise<void> {
    const table = await this.findByIdOrFail(restaurantId, id);

    if (table.status === TABLE_STATUSES.OCCUPIED) {
      throw new BadRequestException(
        'Cannot delete an occupied table. End the session first.',
      );
    }

    // Check for active orders on this table
    const activeOrders = await this.prisma.order.count({
      where: {
        restaurantId,
        tableId: id,
        status: { in: ['active', 'pending'] },
      },
    });

    if (activeOrders > 0) {
      throw new BadRequestException('Cannot delete table with active orders');
    }

    await this.prisma.table.delete({
      where: { id, restaurantId },
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'DELETE',
      'table',
      id,
      {
        tableNumber: table.tableNumber,
      },
    );

    this.logger.log(
      `Table ${table.tableNumber} deleted from restaurant ${restaurantId}`,
    );
    this.changed(restaurantId, id, null, 'deleted');
  }

  async getTableStats(restaurantId: string): Promise<{
    total: number;
    available: number;
    occupied: number;
    reserved: number;
    maintenance: number;
    outOfService: number;
    totalCapacity: number;
    occupiedCapacity: number;
  }> {
    const tables = await this.findAll(restaurantId);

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
    restaurantId: string,
    userId: string,
    count: number,
    defaultCapacity: number = 4,
  ): Promise<Table[]> {
    if (count < 1 || count > 50) {
      throw new BadRequestException('Table count must be between 1 and 50');
    }

    // Check for existing tables
    const existing = await this.prisma.table.count({
      where: { restaurantId },
    });
    const startNumber = existing + 1;

    const tables: Table[] = [];
    const columns = 4;

    for (let i = 0; i < count; i++) {
      const tableNumber = `T${startNumber + i}`;
      const table = await this.prisma.table.create({
        data: {
          restaurantId,
          tableNumber,
          displayName: tableNumber,
          capacity: defaultCapacity,
          position: {
            x: (i % columns) * 140 + 80,
            y: Math.floor(i / columns) * 140 + 80,
          },
          shape: 'square',
          status: TABLE_STATUSES.AVAILABLE,
          settings: {
            isReservable: true,
            defaultTurnoverTime: 60,
          },
          maintenanceLog: [],
        },
      });
      tables.push(table);
    }
    for (const t of tables) {
      this.changed(restaurantId, t.id, t.status, 'created');
    }

    await this.auditLogService.create(
      restaurantId,
      userId,
      'BULK_CREATE',
      'table',
      restaurantId,
      { count, startNumber },
    );

    this.logger.log(
      `Bulk created ${count} tables (T${startNumber}-T${startNumber + count - 1}) for restaurant ${restaurantId}`,
    );

    return tables;
  }
}
