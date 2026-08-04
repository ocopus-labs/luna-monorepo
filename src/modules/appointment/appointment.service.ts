import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MenuService } from '../menu/menu.service';
import { OrderService } from '../order/order.service';
import type { CreateOrderDto } from '../order/dto';
import { AuditLogService } from 'src/lib/common/services/audit-log.service';
import { generateAppointmentNumber } from 'src/lib/common/utils/number-generator.util';
import {
  minutesOfDay,
  parseDateOnlyInTz,
  startOfDayOffsetInTz,
  wallClockMinutesToUtc,
} from 'src/lib/common/utils/date.util';
import type {
  BusinessHours,
  MinuteWindow,
} from 'src/lib/common/utils/business-hours.util';
import {
  DEFAULT_SLOT_GRANULARITY_MINUTES,
  InvalidSlotQueryError,
  generateSlots,
  type BusyBlock,
  type Slot,
  type StaffAvailability,
} from './availability';
import {
  AvailabilityQueryDto,
  CreateAppointmentDto,
  ListAppointmentsQueryDto,
  RescheduleAppointmentDto,
} from './dto';

/** Statuses that still occupy the chair, matching the exclusion constraint. */
const BLOCKING_STATUSES = [
  'scheduled',
  'confirmed',
  'checked_in',
  'in_progress',
  'completed',
];

/**
 * Transitions that are meaningful. Anything else is a client bug, and silently
 * accepting it would let a cancelled appointment be marked completed -- which
 * the exclusion constraint would then start enforcing against, retroactively
 * conflicting with whatever was booked in its place.
 */
const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  scheduled: ['confirmed', 'checked_in', 'cancelled', 'no_show'],
  confirmed: ['checked_in', 'cancelled', 'no_show'],
  checked_in: ['in_progress', 'completed', 'cancelled', 'no_show'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  no_show: [],
};

interface OutletContext {
  timeZone: string;
  businessHours: BusinessHours | null;
}

/** One order line, in the shape `OrderService.createOrder` validates. */
type CheckoutItem = CreateOrderDto['items'][number];

/**
 * A service whose catalog price moved between booking and checkout.
 *
 * Returned to the caller and written to the audit trail, because the customer
 * was quoted `bookedPrice` and is being asked for `chargedPrice`, and somebody
 * at the front desk has to have that conversation.
 */
export interface PriceChange {
  menuItemId: string;
  name: string;
  bookedPrice: number;
  chargedPrice: number;
}

interface ResolvedService {
  menuItemId: string;
  name: string;
  price: number;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  eligibleStaffIds: string[];
  staffId?: string;
}

/**
 * Who the booking is for, on every read.
 *
 * A diary that says "A-4821" instead of a name is not a diary. `name` is the
 * one `Customer` column held in plaintext -- `phone`, `email`, `taxId` and
 * `address` are AES-256-GCM ciphertext with a blind index -- so selecting it
 * needs no decryption and, just as importantly, opens no new PII surface. The
 * front desk that needs a phone number opens the customer record, where the
 * decrypt path and its audit trail already live.
 */
const APPOINTMENT_CUSTOMER = {
  customer: { select: { id: true, name: true } },
} satisfies Prisma.AppointmentInclude;

export const OVERLAP_CONSTRAINT = 'appointments_staff_overlap_excl';

/**
 * The Postgres exclusion violation.
 *
 * Verified against the live database rather than assumed, because the shape is
 * not what the rest of this codebase's error handling expects. Prisma raises a
 * **`PrismaClientUnknownRequestError`** here -- not `PrismaClientKnownRequestError`
 * -- with `code` and `meta` both `undefined`. There is no `P2002` to match on;
 * the SQLSTATE `23P01` and the constraint name exist only inside the message
 * text, wrapped in a `ConnectorError(...)` string.
 *
 * So string matching is not laziness here, it is the only signal available.
 * Both markers are checked: the constraint name alone would miss a future
 * exclusion constraint on resources (Phase 4), and `23P01` alone would catch
 * one that a caller may want to handle differently.
 */
function isOverlapConflict(error: unknown): boolean {
  const message =
    error instanceof Prisma.PrismaClientKnownRequestError
      ? `${error.message} ${JSON.stringify(error.meta ?? {})}`
      : error instanceof Error
        ? error.message
        : '';
  return message.includes(OVERLAP_CONSTRAINT) || message.includes('23P01');
}

@Injectable()
export class AppointmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly menu: MenuService,
    private readonly orders: OrderService,
    private readonly audit: AuditLogService,
  ) {}

  // ==================== reads ====================

  async list(restaurantId: string, query: ListAppointmentsQueryDto) {
    const { timeZone } = await this.outlet(restaurantId);
    const from = parseDateOnlyInTz(query.from, timeZone);
    const toDayStart = parseDateOnlyInTz(query.to, timeZone);
    // Half-open: the end lands on midnight *after* `to`, so the last day is
    // whole. `lte` here would drop nothing but would double-count a booking
    // sitting exactly on the boundary of two queried ranges.
    const to = startOfDayOffsetInTz(toDayStart, 1, timeZone);

    if (to.getTime() <= from.getTime()) {
      throw new BadRequestException('`to` must not precede `from`');
    }

    return this.prisma.appointment.findMany({
      where: {
        restaurantId,
        blockStartAt: { gte: from, lt: to },
        ...(query.staffId ? { staffId: query.staffId } : {}),
        ...(query.status ? { status: query.status } : {}),
      },
      include: APPOINTMENT_CUSTOMER,
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
    });
  }

  async get(restaurantId: string, id: string) {
    return this.getOwned(restaurantId, id);
  }

  /**
   * Bookable slots for one service on one day.
   *
   * Loads the outlet zone and hours, the service's duration and buffers, the
   * staff who may perform it, their shifts minus approved leave, and everything
   * already on their books -- then hands plain data to the pure engine.
   */
  async availability(
    restaurantId: string,
    query: AvailabilityQueryDto,
  ): Promise<{ date: string; timeZone: string; slots: Slot[] }> {
    const { timeZone, businessHours } = await this.outlet(restaurantId);
    const service = await this.resolveService(restaurantId, {
      menuItemId: query.serviceId,
    });

    const staff = await this.staffFor(
      restaurantId,
      query.date,
      service,
      query.staffId,
    );

    const dayStart = parseDateOnlyInTz(query.date, timeZone);
    const dayEnd = startOfDayOffsetInTz(dayStart, 1, timeZone);
    const busy = await this.busyBlocks(restaurantId, dayStart, dayEnd);

    try {
      const slots = generateSlots({
        day: query.date,
        timeZone,
        businessHours,
        durationMinutes: service.durationMinutes,
        bufferBeforeMinutes: service.bufferBeforeMinutes,
        bufferAfterMinutes: service.bufferAfterMinutes,
        staff,
        busy,
        granularityMinutes:
          query.granularityMinutes ?? DEFAULT_SLOT_GRANULARITY_MINUTES,
        now: new Date(),
      });
      return { date: query.date, timeZone, slots };
    } catch (e) {
      if (e instanceof InvalidSlotQueryError) {
        throw new BadRequestException(e.message);
      }
      throw e;
    }
  }

  // ==================== writes ====================

  async create(
    restaurantId: string,
    actorUserId: string,
    dto: CreateAppointmentDto,
  ) {
    const { timeZone } = await this.outlet(restaurantId);

    const services = await Promise.all(
      dto.services.map((line) => this.resolveService(restaurantId, line)),
    );
    if (dto.staffId) await this.assertStaffInTenant(restaurantId, dto.staffId);
    if (dto.customerId) {
      await this.assertCustomerInTenant(restaurantId, dto.customerId);
    }

    const window = this.windowFor(dto.date, dto.startTime, timeZone, services);

    const created = await this.prisma
      .$transaction(async (tx) => {
        const appointment = await tx.appointment.create({
          data: {
            restaurantId,
            appointmentNumber: generateAppointmentNumber(),
            customerId: dto.customerId ?? null,
            staffId: dto.staffId ?? null,
            startAt: window.startAt,
            endAt: window.endAt,
            blockStartAt: window.blockStartAt,
            blockEndAt: window.blockEndAt,
            status: 'scheduled',
            source: dto.source ?? 'pos',
            // Display and dispute history only. Phase 3 re-reads prices from
            // the catalog at checkout and never trusts this snapshot.
            services: services.map((s) => ({
              menuItemId: s.menuItemId,
              name: s.name,
              price: s.price,
              durationMinutes: s.durationMinutes,
              ...(s.staffId ? { staffId: s.staffId } : {}),
            })),
            notes: dto.notes ?? null,
            createdBy: actorUserId,
          },
        });

        await this.audit.create(
          restaurantId,
          actorUserId,
          'appointment.create',
          'appointment',
          appointment.id,
          {
            appointmentNumber: appointment.appointmentNumber,
            staffId: appointment.staffId,
            startAt: appointment.startAt.toISOString(),
            endAt: appointment.endAt.toISOString(),
          },
        );

        return appointment;
      })
      .catch((e: unknown) => {
        if (isOverlapConflict(e)) {
          throw new ConflictException(
            'That time was just booked for this staff member. Pick another slot.',
          );
        }
        throw e;
      });

    return created;
  }

  async reschedule(
    restaurantId: string,
    actorUserId: string,
    id: string,
    dto: RescheduleAppointmentDto,
  ) {
    const existing = await this.getOwned(restaurantId, id);
    if (!ALLOWED_TRANSITIONS[existing.status]) {
      throw new BadRequestException(`Unknown status "${existing.status}"`);
    }
    if (!BLOCKING_STATUSES.includes(existing.status)) {
      throw new BadRequestException(
        `A ${existing.status} appointment cannot be rescheduled`,
      );
    }

    const { timeZone } = await this.outlet(restaurantId);
    const staffId = dto.staffId ?? existing.staffId;
    if (dto.staffId) await this.assertStaffInTenant(restaurantId, dto.staffId);

    // Re-derive the window from the snapshot rather than trusting the client's
    // arithmetic: the durations that produced this booking are what it is.
    const services = this.snapshotServices(existing.services);
    const window = this.windowFor(dto.date, dto.startTime, timeZone, services);

    return this.prisma
      .$transaction(async (tx) => {
        const updated = await tx.appointment.update({
          where: { id },
          data: {
            staffId,
            startAt: window.startAt,
            endAt: window.endAt,
            blockStartAt: window.blockStartAt,
            blockEndAt: window.blockEndAt,
          },
        });

        await this.audit.create(
          restaurantId,
          actorUserId,
          'appointment.reschedule',
          'appointment',
          id,
          {
            from: existing.startAt.toISOString(),
            to: updated.startAt.toISOString(),
            staffId,
          },
        );

        return updated;
      })
      .catch((e: unknown) => {
        if (isOverlapConflict(e)) {
          throw new ConflictException(
            'That time is already booked for this staff member.',
          );
        }
        throw e;
      });
  }

  async updateStatus(
    restaurantId: string,
    actorUserId: string,
    id: string,
    status: string,
    reason?: string,
  ) {
    const existing = await this.getOwned(restaurantId, id);
    const allowed = ALLOWED_TRANSITIONS[existing.status];
    if (!allowed) {
      throw new BadRequestException(`Unknown status "${existing.status}"`);
    }
    if (!allowed.includes(status)) {
      throw new BadRequestException(
        `Cannot move an appointment from ${existing.status} to ${status}`,
      );
    }

    const now = new Date();
    const stamps: Record<string, Partial<Prisma.AppointmentUpdateInput>> = {
      confirmed: { confirmedAt: now },
      checked_in: { checkedInAt: now },
      in_progress: { startedAt: now },
      completed: { completedAt: now },
      cancelled: { cancelledAt: now, cancellationReason: reason ?? null },
      no_show: { cancelledAt: now, cancellationReason: reason ?? null },
    };

    return this.prisma
      .$transaction(async (tx) => {
        const updated = await tx.appointment.update({
          where: { id },
          data: { status, ...(stamps[status] ?? {}) },
        });

        await this.audit.create(
          restaurantId,
          actorUserId,
          `appointment.${status}`,
          'appointment',
          id,
          { from: existing.status, to: status },
        );

        return updated;
      })
      .catch((e: unknown) => {
        // Re-entering a blocking status (checked_in -> in_progress) re-arms the
        // constraint against rows booked while this one was free.
        if (isOverlapConflict(e)) {
          throw new ConflictException(
            'That slot has since been booked for this staff member.',
          );
        }
        throw e;
      });
  }

  /**
   * Turn a completed appointment into an order.
   *
   * The hard rule from the spec, and the reason this method is short: an
   * appointment never computes a price. It contributes *which* services were
   * performed and *for whom*; `OrderService` does the rest — tax, discounts,
   * currency, invoice numbering, loyalty, analytics, the order-limit check.
   * Everything after this call is the flow a walk-in already takes.
   *
   * Prices come from the catalog as it stands right now, never from
   * `appointment.services`. That snapshot is a record of what the customer was
   * quoted, which is exactly why it must not be what they are charged: it is
   * written at booking time from client-supplied service ids, and a booking may
   * sit in the diary for weeks. Where the two differ, the difference is
   * returned rather than swallowed — a front desk that discovers a price change
   * from the customer's reaction has been let down by the software.
   */
  async checkout(
    restaurantId: string,
    actorUserId: string,
    actorName: string,
    id: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const appointment = await this.getOwned(restaurantId, id);

    if (appointment.status !== 'completed') {
      throw new BadRequestException(
        `Only a completed appointment can be checked out — this one is ${appointment.status}.`,
      );
    }
    // Advisory. The claim inside the order transaction is what actually
    // decides it; this exists so the ordinary second click gets a sentence
    // instead of a rolled-back order.
    if (appointment.orderId) {
      throw new ConflictException(
        'This appointment has already been checked out.',
      );
    }

    const { items, performedBy, priceChanges } = await this.repriceForCheckout(
      restaurantId,
      this.snapshotServices(appointment.services),
      appointment.staffId,
    );

    const { order } = await this.orders.createOrder(
      restaurantId,
      actorUserId,
      actorName,
      {
        // Salon work is consumed on the premises, and `dine_in` is the
        // on-premises bucket this schema has. Widening `OrderType` for a
        // vertical is a display problem wearing a data problem's clothes —
        // `orderSource` below is what analytics splits booked from walk-in on,
        // and the label belongs in the frontend's catalog vocabulary.
        orderType: 'dine_in',
        customerId: appointment.customerId ?? undefined,
        items,
      },
      context,
      {
        orderSource: 'appointment',
        orderChannel: 'appointment',
        appointmentId: appointment.id,
        // Commission follows the line. This is the one place in the product
        // that knows who actually did the work.
        performedBy,
        // The work is done; whether the catalog would still take a booking for
        // it is no longer the question.
        allowUnavailableItems: true,
      },
    );

    await this.audit.create(
      restaurantId,
      actorUserId,
      'appointment.checkout',
      'appointment',
      appointment.id,
      {
        orderId: order.id,
        orderNumber: order.orderNumber,
        ...(priceChanges.length > 0 && { priceChanges }),
      },
    );

    return {
      message: 'Appointment checked out',
      order,
      appointment: { ...appointment, orderId: order.id },
      priceChanges,
    };
  }

  // ==================== internals ====================

  private async outlet(restaurantId: string): Promise<OutletContext> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      // The promoted column, never `settings.timezone` -- the two can drift and
      // the column is the source of truth (schema.prisma:27-34).
      select: { timezone: true, settings: true },
    });
    if (!business) throw new NotFoundException('Business not found');

    const settings = (business.settings ?? {}) as {
      businessHours?: BusinessHours;
    };
    return {
      timeZone: business.timezone,
      businessHours: settings.businessHours ?? null,
    };
  }

  private async getOwned(restaurantId: string, id: string) {
    const appointment = await this.prisma.appointment.findFirst({
      where: { id, restaurantId },
      include: APPOINTMENT_CUSTOMER,
    });
    if (!appointment) throw new NotFoundException('Appointment not found');
    return appointment;
  }

  /**
   * The database cannot enforce this. `appointments.staff_id` references
   * `business_users(id)` with no tenant component, so Postgres will happily
   * accept one tenant's appointment assigned to another tenant's staff --
   * verified directly against the live schema. The schedule module omits the
   * equivalent check on `businessUserId` and is a cross-tenant write path
   * because of it.
   */
  private async assertStaffInTenant(restaurantId: string, staffId: string) {
    const staff = await this.prisma.businessUser.findFirst({
      where: { id: staffId, restaurantId },
      select: { id: true },
    });
    if (!staff) {
      throw new BadRequestException('Staff member not found in this business');
    }
  }

  private async assertCustomerInTenant(
    restaurantId: string,
    customerId: string,
  ) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, restaurantId },
      select: { id: true },
    });
    if (!customer) {
      throw new BadRequestException('Customer not found in this business');
    }
  }

  private async resolveService(
    restaurantId: string,
    line: { menuItemId: string; staffId?: string },
  ): Promise<ResolvedService> {
    // MenuService scopes by restaurant and 404s otherwise.
    const item = await this.menu.getItemById(restaurantId, line.menuItemId);

    const duration = item.durationMinutes;
    if (!duration || duration <= 0) {
      throw new BadRequestException(
        `"${item.name}" has no duration set, so it cannot be booked. Add one on the service.`,
      );
    }

    return {
      menuItemId: item.id,
      name: item.name,
      price: item.price,
      durationMinutes: duration,
      bufferBeforeMinutes: item.bufferBeforeMinutes ?? 0,
      bufferAfterMinutes: item.bufferAfterMinutes ?? 0,
      eligibleStaffIds: item.eligibleStaffIds ?? [],
      staffId: line.staffId,
    };
  }

  /**
   * Price the booked services from the catalog, now.
   *
   * Only `menuItemId` survives from the snapshot — the name and price are both
   * re-read, so an order line says what the catalog says today. Quantity is
   * always 1: a booking is a block of time, and two haircuts are two lines
   * because they are two blocks.
   */
  private async repriceForCheckout(
    restaurantId: string,
    lines: ResolvedService[],
    bookedStaffId: string | null,
  ): Promise<{
    items: CheckoutItem[];
    performedBy: (string | null)[];
    priceChanges: PriceChange[];
  }> {
    const menu = await this.menu.getMenu(restaurantId);
    const byId = new Map(menu.items.map((item) => [item.id, item]));

    const items: CheckoutItem[] = [];
    // Built in the same loop as `items` so the index alignment `createOrder`
    // relies on cannot drift — a line that is skipped is skipped from both.
    const performedBy: (string | null)[] = [];
    const priceChanges: PriceChange[] = [];
    const missing: string[] = [];

    for (const line of lines) {
      const current = byId.get(line.menuItemId);
      if (!current) {
        // Deleted from the catalog. There is no price to re-read and inventing
        // one from the snapshot is precisely what this method exists to avoid,
        // so say which service and stop. The operator can restore it or ring
        // the sale up as an ordinary order.
        missing.push(line.name || line.menuItemId);
        continue;
      }

      if (current.price !== line.price) {
        priceChanges.push({
          menuItemId: current.id,
          name: current.name,
          bookedPrice: line.price,
          chargedPrice: current.price,
        });
      }

      items.push({
        menuItemId: current.id,
        name: current.name,
        quantity: 1,
        basePrice: current.price,
      });
      // The line's own staff member when the booking named one, otherwise
      // whoever the booking is against.
      performedBy.push(line.staffId ?? bookedStaffId);
    }

    if (missing.length > 0) {
      throw new BadRequestException(
        `No longer in the catalog, so there is no price to charge: ${missing.join(', ')}. Restore the service or ring this sale up manually.`,
      );
    }
    if (items.length === 0) {
      throw new BadRequestException(
        'This appointment has no services recorded and cannot be checked out',
      );
    }

    return { items, performedBy, priceChanges };
  }

  /** Re-read durations from a stored snapshot for reschedule. */
  private snapshotServices(services: Prisma.JsonValue): ResolvedService[] {
    const lines = Array.isArray(services)
      ? (services as unknown as Partial<ResolvedService>[])
      : [];
    if (lines.length === 0) {
      throw new BadRequestException(
        'This appointment has no services recorded and cannot be rescheduled',
      );
    }
    return lines.map((l) => ({
      menuItemId: l.menuItemId ?? '',
      name: l.name ?? '',
      price: l.price ?? 0,
      durationMinutes: l.durationMinutes ?? 0,
      bufferBeforeMinutes: l.bufferBeforeMinutes ?? 0,
      bufferAfterMinutes: l.bufferAfterMinutes ?? 0,
      eligibleStaffIds: [],
      // Carried through for commission. A booking may name a different member
      // per service -- a colour by one stylist, the cut by another -- and the
      // payout has to follow the line, not the booking.
      ...(l.staffId ? { staffId: l.staffId } : {}),
    }));
  }

  /**
   * Service and occupied windows for a booking, composed server-side.
   *
   * The client sends a date and a wall-clock start; every instant is derived
   * here. Accepting timestamps from the client would mean trusting its idea of
   * the outlet's timezone, which is the same class of mistake as trusting a
   * price.
   */
  private windowFor(
    date: string,
    startTime: string,
    timeZone: string,
    services: ResolvedService[],
  ) {
    const startMinutes = minutesOfDay(startTime);
    if (startMinutes === null) {
      throw new BadRequestException('startTime must be a 24-hour HH:mm time');
    }

    const duration = services.reduce((n, s) => n + s.durationMinutes, 0);
    if (duration <= 0) {
      throw new BadRequestException(
        'These services have no duration and cannot be booked',
      );
    }
    // Buffers bracket the whole booking, not each line: the chair is set up
    // once at the start and turned over once at the end.
    const before = services[0].bufferBeforeMinutes;
    const after = services[services.length - 1].bufferAfterMinutes;

    const blockStart = startMinutes - before;
    const blockEnd = startMinutes + duration + after;
    if (blockStart < 0 || blockEnd > 1440) {
      throw new BadRequestException(
        'A booking cannot cross midnight in the outlet’s timezone',
      );
    }

    return {
      startAt: wallClockMinutesToUtc(date, startMinutes, timeZone),
      endAt: wallClockMinutesToUtc(date, startMinutes + duration, timeZone),
      blockStartAt: wallClockMinutesToUtc(date, blockStart, timeZone),
      blockEndAt: wallClockMinutesToUtc(date, blockEnd, timeZone),
    };
  }

  /**
   * Staff who may perform this service, with their working windows for the day.
   *
   * Windows are wall-clock minutes because that is what a `Shift` row holds --
   * a `@db.Date` and two `HH:mm` strings. Approved leave removes the whole day;
   * partial-day leave is not modelled by `LeaveRequest`, which stores dates
   * only.
   */
  private async staffFor(
    restaurantId: string,
    date: string,
    service: ResolvedService,
    onlyStaffId?: string,
  ): Promise<StaffAvailability[]> {
    if (onlyStaffId) await this.assertStaffInTenant(restaurantId, onlyStaffId);

    const eligible = service.eligibleStaffIds;
    if (onlyStaffId && eligible.length > 0 && !eligible.includes(onlyStaffId)) {
      return [];
    }

    // `Shift.date` is a DATE column; Prisma matches it against UTC midnight.
    const dayKey = new Date(`${date}T00:00:00.000Z`);

    const shifts = await this.prisma.shift.findMany({
      where: {
        restaurantId,
        date: dayKey,
        status: { not: 'cancelled' },
        ...(onlyStaffId ? { businessUserId: onlyStaffId } : {}),
        ...(eligible.length > 0 ? { businessUserId: { in: eligible } } : {}),
      },
      select: { businessUserId: true, startTime: true, endTime: true },
    });
    if (shifts.length === 0) return [];

    const staffIds = [...new Set(shifts.map((s) => s.businessUserId))];
    const onLeave = await this.prisma.leaveRequest.findMany({
      where: {
        restaurantId,
        status: 'approved',
        businessUserId: { in: staffIds },
        startDate: { lte: dayKey },
        endDate: { gte: dayKey },
      },
      select: { businessUserId: true },
    });
    const unavailable = new Set(onLeave.map((l) => l.businessUserId));

    const byStaff = new Map<string, MinuteWindow[]>();
    for (const shift of shifts) {
      if (unavailable.has(shift.businessUserId)) continue;
      const start = minutesOfDay(shift.startTime);
      const end = minutesOfDay(shift.endTime);
      // A shift whose times will not parse is dropped rather than defaulted.
      // `schedule.service.ts` yields NaN here and reports no conflict.
      if (start === null || end === null || end <= start) continue;

      const list = byStaff.get(shift.businessUserId);
      if (list) list.push({ start, end });
      else byStaff.set(shift.businessUserId, [{ start, end }]);
    }

    return [...byStaff.entries()].map(([staffId, windows]) => ({
      staffId,
      shifts: windows,
    }));
  }

  private async busyBlocks(
    restaurantId: string,
    from: Date,
    to: Date,
  ): Promise<BusyBlock[]> {
    const rows = await this.prisma.appointment.findMany({
      where: {
        restaurantId,
        status: { in: BLOCKING_STATUSES },
        staffId: { not: null },
        // Overlap, not containment: a booking that began before the window is
        // still occupying part of it.
        blockStartAt: { lt: to },
        blockEndAt: { gt: from },
      },
      select: { staffId: true, blockStartAt: true, blockEndAt: true },
    });

    return rows
      .filter((r): r is typeof r & { staffId: string } => r.staffId !== null)
      .map((r) => ({
        staffId: r.staffId,
        start: r.blockStartAt,
        end: r.blockEndAt,
      }));
  }
}
