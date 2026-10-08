import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
// Imported directly rather than through the `src/lib/common` barrel: that
// barrel re-exports the ESM-only Better Auth decorators, which the Jest
// transform cannot load.
import { minutesOfDay } from 'src/lib/common/utils/date.util';
import type { MinuteWindow } from 'src/lib/common/utils/business-hours.util';
import {
  AuditLogService,
  type AuditContext,
} from 'src/lib/common/services/audit-log.service';
import {
  CreateShiftTemplateDto,
  UpdateShiftTemplateDto,
  CreateShiftDto,
  UpdateShiftDto,
  CreateLeaveRequestDto,
  SHIFT_BREAK_MAX,
  SCHEDULE_RANGE_MAX_DAYS,
  type BulkShiftErrorDto,
  type LeaveRequestDto,
  type OvertimeReportDto,
  type RosterEntryDto,
  type ScheduleMemberDto,
  type ScheduleShiftDto,
  type ShiftConflictDto,
  type ShiftTemplateDto,
} from './dto';

const MINUTES_PER_DAY = 1440;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A client that can run the queries below: the service's or a transaction's. */
type Db = Prisma.TransactionClient | PrismaService;

/** Names only (BE-TEAM-29, D8): no emails on schedule payloads. */
const MEMBER_SELECT = {
  id: true,
  role: true,
  user: { select: { id: true, name: true } },
} as const;

const SHIFT_INCLUDE = {
  businessUser: { select: MEMBER_SELECT },
  template: { select: { id: true, name: true, color: true } },
} as const;

interface ShiftRow {
  id: string;
  businessUserId: string;
  templateId: string | null;
  date: Date;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  status: string;
  notes: string | null;
  template?: { id: string; name: string; color: string | null } | null;
  businessUser?: ScheduleMemberDto;
}

/** A `DATE` column comes back at UTC midnight, so its ISO prefix is the key. */
export const dateKeyOf = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * Parse a business date key to the UTC-midnight `Date` a `DATE` column wants
 * (BE-TEAM-21). An ISO instant (the MCP tools send those) contributes its
 * calendar prefix, never its UTC shift: `2026-08-10T00:30+05:30` is the 10th.
 */
export function parseDateKey(value: string, field = 'date'): Date {
  const key = /^(\d{4}-\d{2}-\d{2})/.exec(value ?? '')?.[1];
  const parsed = key ? new Date(`${key}T00:00:00.000Z`) : null;
  if (!key || !parsed || isNaN(parsed.getTime()) || dateKeyOf(parsed) !== key) {
    throw new BadRequestException(`${field} must be a real date (YYYY-MM-DD)`);
  }
  return parsed;
}

/**
 * `startDate`..`endDate` as dates, end ≥ start, at most 42 days (BE-TEAM-24).
 * Used by the roster and overtime routes and by the MCP tools, so neither
 * path can ask for an unbounded range or turn a typo into a 500.
 */
export function parseRange(query: { startDate: string; endDate: string }): {
  start: Date;
  end: Date;
} {
  const start = parseDateKey(query.startDate, 'startDate');
  const end = parseDateKey(query.endDate, 'endDate');
  if (end < start) {
    throw new BadRequestException('endDate must be on or after startDate');
  }
  if (
    (end.getTime() - start.getTime()) / DAY_MS + 1 >
    SCHEDULE_RANGE_MAX_DAYS
  ) {
    throw new BadRequestException(
      `The range can be at most ${SCHEDULE_RANGE_MAX_DAYS} days`,
    );
  }
  return { start, end };
}

/** Length of a `HH:mm`–`HH:mm` shift in minutes (overnight aware); null if unreadable or zero. */
export function shiftLengthMinutes(start: string, end: string): number | null {
  const s = minutesOfDay(start);
  const e = minutesOfDay(end);
  if (s === null || e === null || s === e) return null;
  return e > s ? e - s : e + MINUTES_PER_DAY - s;
}

/** start = end, or a break as long as the shift, is refused (BE-TEAM-21, Q25). */
export function assertShiftTimes(
  startTime: string,
  endTime: string,
  breakMinutes = 0,
): void {
  if (startTime === endTime) {
    throw new BadRequestException({
      code: 'SHIFT_ZERO_LENGTH',
      message: 'A shift needs a start and an end: they are the same time.',
    });
  }
  const length = shiftLengthMinutes(startTime, endTime);
  if (length === null) {
    throw new BadRequestException('startTime and endTime must be HH:mm');
  }
  if (breakMinutes > SHIFT_BREAK_MAX || breakMinutes >= length) {
    throw new BadRequestException({
      code: 'SHIFT_BREAK_TOO_LONG',
      message: `The break must be shorter than the shift (and at most ${SHIFT_BREAK_MAX} minutes).`,
    });
  }
}

@Injectable()
export class ScheduleService {
  private readonly logger = new Logger(ScheduleService.name);

  constructor(
    private prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
  ) {}

  // ============ MAPPERS ============

  private toShiftDto(shift: ShiftRow): ScheduleShiftDto {
    const start = minutesOfDay(shift.startTime);
    const end = minutesOfDay(shift.endTime);
    return {
      id: shift.id,
      businessUserId: shift.businessUserId,
      templateId: shift.templateId,
      date: dateKeyOf(shift.date),
      startTime: shift.startTime,
      endTime: shift.endTime,
      breakMinutes: shift.breakMinutes,
      status: shift.status,
      notes: shift.notes,
      overnight: start !== null && end !== null && end <= start,
      template: shift.template ?? null,
      ...(shift.businessUser ? { businessUser: shift.businessUser } : {}),
    };
  }

  private toTemplateDto(t: ShiftTemplateDto): ShiftTemplateDto {
    return {
      id: t.id,
      name: t.name,
      startTime: t.startTime,
      endTime: t.endTime,
      breakMinutes: t.breakMinutes,
      color: t.color ?? null,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    };
  }

  private toLeaveDto(l: {
    id: string;
    businessUserId: string;
    type: string;
    startDate: Date;
    endDate: Date;
    reason: string | null;
    status: string;
    approvedBy: string | null;
    approvedAt: Date | null;
    createdAt: Date;
    businessUser: ScheduleMemberDto;
  }): LeaveRequestDto {
    return {
      id: l.id,
      businessUserId: l.businessUserId,
      type: l.type,
      startDate: dateKeyOf(l.startDate),
      endDate: dateKeyOf(l.endDate),
      reason: l.reason,
      status: l.status,
      approvedBy: l.approvedBy,
      approvedAt: l.approvedAt,
      createdAt: l.createdAt,
      businessUser: l.businessUser,
    };
  }

  private static conflictsOf(rows: ShiftRow[]): ShiftConflictDto[] {
    return rows.map((c) => ({
      shiftId: c.id,
      date: dateKeyOf(c.date),
      startTime: c.startTime,
      endTime: c.endTime,
    }));
  }

  private static conflictError(rows: ShiftRow[]): ConflictException {
    const conflicts = ScheduleService.conflictsOf(rows);
    return new ConflictException({
      code: 'SHIFT_CONFLICT',
      message:
        'This shift overlaps another shift for the same person: ' +
        conflicts
          .map((c) => `${c.date} ${c.startTime}-${c.endTime}`)
          .join(', '),
      details: { conflicts },
    });
  }

  // ============ GUARDS ============

  /**
   * The rostered person must be an active member of *this* business
   * (BE-TEAM-19). The id comes from the client; without this a member of
   * business B could be put on A's rota, and A's roster would then hand back
   * B's member's name.
   */
  private async assertActiveMember(
    db: Db,
    restaurantId: string,
    businessUserId: string,
  ): Promise<void> {
    const member = await db.businessUser.findFirst({
      where: { id: businessUserId, restaurantId, status: 'active' },
      select: { id: true },
    });
    if (!member) {
      throw new BadRequestException({
        code: 'SHIFT_MEMBER_INVALID',
        message: 'That person is not an active member of this business.',
      });
    }
  }

  private async assertTemplate(
    db: Db,
    restaurantId: string,
    templateId: string,
  ): Promise<void> {
    const template = await db.shiftTemplate.findFirst({
      where: { id: templateId, restaurantId },
      select: { id: true },
    });
    if (!template) {
      throw new NotFoundException(
        `Shift template with ID ${templateId} not found`,
      );
    }
  }

  /**
   * Serialise rota writes per member for the rest of the transaction, so two
   * managers saving overlapping shifts at once can't both pass the conflict
   * check (BE-TEAM-20).
   */
  private async lockMember(
    tx: Prisma.TransactionClient,
    restaurantId: string,
    businessUserId: string,
  ): Promise<void> {
    const key = `${restaurantId}:${businessUserId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
  }

  // ============ SHIFT TEMPLATE METHODS ============

  async createShiftTemplate(
    restaurantId: string,
    dto: CreateShiftTemplateDto,
    userId: string,
    context?: AuditContext,
  ): Promise<ShiftTemplateDto> {
    assertShiftTimes(dto.startTime, dto.endTime, dto.breakMinutes ?? 0);
    const template = await this.prisma.shiftTemplate.create({
      data: {
        restaurantId,
        name: dto.name,
        startTime: dto.startTime,
        endTime: dto.endTime,
        breakMinutes: dto.breakMinutes ?? 0,
        color: dto.color,
      },
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'CREATE_SHIFT_TEMPLATE',
      'schedule',
      template.id,
      {
        after: {
          name: template.name,
          startTime: template.startTime,
          endTime: template.endTime,
          breakMinutes: template.breakMinutes,
        },
      },
      context,
    );

    return this.toTemplateDto(template);
  }

  async updateShiftTemplate(
    restaurantId: string,
    id: string,
    dto: UpdateShiftTemplateDto,
    userId: string,
    context?: AuditContext,
  ): Promise<ShiftTemplateDto> {
    const existing = await this.prisma.shiftTemplate.findFirst({
      where: { id, restaurantId },
    });
    if (!existing) {
      throw new NotFoundException(`Shift template with ID ${id} not found`);
    }
    const next = {
      name: dto.name ?? existing.name,
      startTime: dto.startTime ?? existing.startTime,
      endTime: dto.endTime ?? existing.endTime,
      breakMinutes: dto.breakMinutes ?? existing.breakMinutes,
      color: dto.color !== undefined ? dto.color : existing.color,
    };
    assertShiftTimes(next.startTime, next.endTime, next.breakMinutes);

    // Scoped update: `id` alone would let a write land on another tenant's row.
    await this.prisma.shiftTemplate.updateMany({
      where: { id, restaurantId },
      data: next,
    });
    const saved = await this.prisma.shiftTemplate.findFirst({
      where: { id, restaurantId },
    });
    if (!saved) {
      throw new NotFoundException(`Shift template with ID ${id} not found`);
    }

    await this.auditLogService.create(
      restaurantId,
      userId,
      'UPDATE_SHIFT_TEMPLATE',
      'schedule',
      id,
      {
        before: {
          name: existing.name,
          startTime: existing.startTime,
          endTime: existing.endTime,
          breakMinutes: existing.breakMinutes,
          color: existing.color,
        },
        after: next,
      },
      context,
    );
    return this.toTemplateDto(saved);
  }

  /**
   * Delete a template. Shifts that used it keep their times and are unlinked
   * in the same transaction (the FK has no `onDelete`, so the delete would
   * otherwise fail for any template that was ever used).
   */
  async deleteShiftTemplate(
    restaurantId: string,
    id: string,
    userId: string,
    context?: AuditContext,
  ): Promise<{ unlinkedShifts: number }> {
    const existing = await this.prisma.shiftTemplate.findFirst({
      where: { id, restaurantId },
    });
    if (!existing) {
      throw new NotFoundException(`Shift template with ID ${id} not found`);
    }
    const unlinked = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.shift.updateMany({
        where: { restaurantId, templateId: id },
        data: { templateId: null },
      });
      await tx.shiftTemplate.deleteMany({ where: { id, restaurantId } });
      return count;
    });
    await this.auditLogService.create(
      restaurantId,
      userId,
      'DELETE_SHIFT_TEMPLATE',
      'schedule',
      id,
      { before: { name: existing.name }, unlinkedShifts: unlinked },
      context,
    );
    return { unlinkedShifts: unlinked };
  }

  async getShiftTemplates(restaurantId: string): Promise<ShiftTemplateDto[]> {
    const templates = await this.prisma.shiftTemplate.findMany({
      where: { restaurantId },
      orderBy: { name: 'asc' },
    });
    return templates.map((t) => this.toTemplateDto(t));
  }

  // ============ SHIFT METHODS ============

  async createShift(
    restaurantId: string,
    dto: CreateShiftDto,
    userId: string,
    context?: AuditContext,
    opts: { audit?: boolean } = {},
  ): Promise<ScheduleShiftDto> {
    const shiftDate = parseDateKey(dto.date);
    const breakMinutes = dto.breakMinutes ?? 0;
    assertShiftTimes(dto.startTime, dto.endTime, breakMinutes);
    if (dto.templateId) {
      await this.assertTemplate(this.prisma, restaurantId, dto.templateId);
    }

    const shift = await this.prisma.$transaction(async (tx) => {
      await this.assertActiveMember(tx, restaurantId, dto.businessUserId);
      await this.lockMember(tx, restaurantId, dto.businessUserId);
      const conflicts = await this.findConflicts(
        tx,
        restaurantId,
        dto.businessUserId,
        shiftDate,
        dto.startTime,
        dto.endTime,
      );
      if (conflicts.length > 0) throw ScheduleService.conflictError(conflicts);

      return tx.shift.create({
        data: {
          restaurantId,
          businessUserId: dto.businessUserId,
          templateId: dto.templateId,
          date: shiftDate,
          startTime: dto.startTime,
          endTime: dto.endTime,
          breakMinutes,
          notes: dto.notes,
          createdBy: userId,
        },
        include: SHIFT_INCLUDE,
      });
    });

    if (opts.audit !== false) {
      await this.auditLogService.create(
        restaurantId,
        userId,
        'CREATE_SHIFT',
        'schedule',
        shift.id,
        {
          after: {
            businessUserId: shift.businessUserId,
            date: dateKeyOf(shift.date),
            startTime: shift.startTime,
            endTime: shift.endTime,
            breakMinutes: shift.breakMinutes,
            templateId: shift.templateId,
            hasNotes: !!shift.notes,
          },
        },
        context,
      );
    }

    return this.toShiftDto(shift);
  }

  /**
   * Each row succeeds or fails on its own (BE-TEAM-22): the result lists the
   * created shifts and, per failed row, its index, code and any clashes.
   */
  async bulkCreateShifts(
    restaurantId: string,
    shifts: CreateShiftDto[],
    userId: string,
    context?: AuditContext,
  ): Promise<{ created: ScheduleShiftDto[]; errors: BulkShiftErrorDto[] }> {
    const created: ScheduleShiftDto[] = [];
    const errors: BulkShiftErrorDto[] = [];

    for (let i = 0; i < shifts.length; i++) {
      try {
        created.push(
          await this.createShift(restaurantId, shifts[i], userId, context, {
            audit: false,
          }),
        );
      } catch (error) {
        errors.push(ScheduleService.bulkError(i, error));
      }
    }

    await this.auditLogService.create(
      restaurantId,
      userId,
      'BULK_CREATE_SHIFTS',
      'schedule',
      null,
      {
        requested: shifts.length,
        created: created.length,
        failed: errors.length,
        shiftIds: created.map((s) => s.id),
      },
      context,
    );

    return { created, errors };
  }

  private static bulkError(index: number, error: unknown): BulkShiftErrorDto {
    if (error instanceof HttpException) {
      const body = error.getResponse() as
        | string
        | {
            code?: string;
            message?: string | string[];
            details?: { conflicts?: ShiftConflictDto[] };
          };
      if (typeof body === 'string') {
        return { index, code: 'BAD_REQUEST', message: body };
      }
      const message = Array.isArray(body.message)
        ? body.message.join('; ')
        : (body.message ?? error.message);
      return {
        index,
        code:
          body.code ??
          (error.getStatus() === 404 ? 'NOT_FOUND' : 'BAD_REQUEST'),
        message,
        ...(body.details?.conflicts
          ? { conflicts: body.details.conflicts }
          : {}),
      };
    }
    return {
      index,
      code: 'BAD_REQUEST',
      message: error instanceof Error ? error.message : 'Unknown error',
    };
  }

  /** Partial edit of a scheduled shift (BE-TEAM-23); a cancelled one is final. */
  async updateShift(
    restaurantId: string,
    id: string,
    dto: UpdateShiftDto,
    userId: string,
    context?: AuditContext,
  ): Promise<ScheduleShiftDto> {
    const existing = await this.prisma.shift.findFirst({
      where: { id, restaurantId },
    });
    if (!existing) throw new NotFoundException(`Shift with ID ${id} not found`);
    if (existing.status === 'cancelled') {
      throw new ConflictException({
        code: 'SHIFT_NOT_EDITABLE',
        message: 'This shift was cancelled and can no longer be changed.',
      });
    }

    const next = {
      businessUserId: dto.businessUserId ?? existing.businessUserId,
      templateId:
        dto.templateId !== undefined ? dto.templateId : existing.templateId,
      date: dto.date ? parseDateKey(dto.date) : existing.date,
      startTime: dto.startTime ?? existing.startTime,
      endTime: dto.endTime ?? existing.endTime,
      breakMinutes: dto.breakMinutes ?? existing.breakMinutes,
      notes: dto.notes !== undefined ? dto.notes : existing.notes,
    };
    assertShiftTimes(next.startTime, next.endTime, next.breakMinutes);
    if (next.templateId && next.templateId !== existing.templateId) {
      await this.assertTemplate(this.prisma, restaurantId, next.templateId);
    }

    const saved = await this.prisma.$transaction(async (tx) => {
      await this.assertActiveMember(tx, restaurantId, next.businessUserId);
      await this.lockMember(tx, restaurantId, next.businessUserId);
      const conflicts = await this.findConflicts(
        tx,
        restaurantId,
        next.businessUserId,
        next.date,
        next.startTime,
        next.endTime,
        id,
      );
      if (conflicts.length > 0) throw ScheduleService.conflictError(conflicts);

      await tx.shift.updateMany({ where: { id, restaurantId }, data: next });
      return tx.shift.findFirst({
        where: { id, restaurantId },
        include: SHIFT_INCLUDE,
      });
    });
    if (!saved) throw new NotFoundException(`Shift with ID ${id} not found`);

    await this.auditLogService.create(
      restaurantId,
      userId,
      'UPDATE_SHIFT',
      'schedule',
      id,
      {
        before: {
          businessUserId: existing.businessUserId,
          date: dateKeyOf(existing.date),
          startTime: existing.startTime,
          endTime: existing.endTime,
          breakMinutes: existing.breakMinutes,
          templateId: existing.templateId,
        },
        after: {
          businessUserId: next.businessUserId,
          date: dateKeyOf(next.date),
          startTime: next.startTime,
          endTime: next.endTime,
          breakMinutes: next.breakMinutes,
          templateId: next.templateId,
        },
        notesChanged: dto.notes !== undefined && dto.notes !== existing.notes,
      },
      context,
    );
    return this.toShiftDto(saved);
  }

  /**
   * Cancel a shift (BE-TEAM-23). The row stays, with `status: 'cancelled'`, so
   * the rota's history survives. Cancelling an already-cancelled shift is a
   * 409 `SHIFT_NOT_EDITABLE`, so a stale screen learns its state was wrong.
   */
  async cancelShift(
    restaurantId: string,
    id: string,
    userId: string,
    context?: AuditContext,
  ): Promise<ScheduleShiftDto> {
    const { count } = await this.prisma.shift.updateMany({
      where: { id, restaurantId, status: { not: 'cancelled' } },
      data: { status: 'cancelled' },
    });
    const shift = await this.prisma.shift.findFirst({
      where: { id, restaurantId },
      include: SHIFT_INCLUDE,
    });
    if (!shift) throw new NotFoundException(`Shift with ID ${id} not found`);
    if (count === 0) {
      throw new ConflictException({
        code: 'SHIFT_NOT_EDITABLE',
        message: 'This shift is already cancelled.',
      });
    }
    await this.auditLogService.create(
      restaurantId,
      userId,
      'CANCEL_SHIFT',
      'schedule',
      id,
      {
        businessUserId: shift.businessUserId,
        date: dateKeyOf(shift.date),
        startTime: shift.startTime,
        endTime: shift.endTime,
      },
      context,
    );
    return this.toShiftDto(shift);
  }

  /** Non-cancelled shifts in `[startDate, endDate]`, grouped by member. */
  /**
   * The rota for a date range. `viewer` decides whose shift notes are shown:
   * managers see all; anyone else sees notes on their own shifts only, so a
   * manager's remark about one person isn't read by the whole team.
   */
  async getRoster(
    restaurantId: string,
    startDate: Date,
    endDate: Date,
    viewer?: { businessUserId?: string; seesAllNotes: boolean },
  ): Promise<RosterEntryDto[]> {
    const shifts = await this.prisma.shift.findMany({
      where: {
        restaurantId,
        status: { not: 'cancelled' },
        date: { gte: startDate, lte: endDate },
      },
      include: SHIFT_INCLUDE,
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    });

    const byMember = new Map<string, RosterEntryDto>();
    for (const shift of shifts) {
      let entry = byMember.get(shift.businessUserId);
      if (!entry) {
        entry = {
          businessUserId: shift.businessUserId,
          businessUser: shift.businessUser,
          shifts: [],
        };
        byMember.set(shift.businessUserId, entry);
      }
      // The member is on the entry; don't repeat it on every shift.
      const dto = this.toShiftDto({ ...shift, businessUser: undefined });
      const ownShift =
        !!viewer?.businessUserId &&
        viewer.businessUserId === shift.businessUserId;
      if (viewer && !viewer.seesAllNotes && !ownShift) dto.notes = null;
      entry.shifts.push(dto);
    }
    return [...byMember.values()];
  }

  /**
   * Shifts that would clash with a proposed one. Refuses a member who is not
   * an active member of this business, so the route can't be used to read
   * another tenant's rota (BE-TEAM-19).
   */
  async detectConflicts(
    restaurantId: string,
    businessUserId: string,
    date: Date,
    startTime: string,
    endTime: string,
    excludeShiftId?: string,
  ): Promise<ShiftConflictDto[]> {
    await this.assertActiveMember(this.prisma, restaurantId, businessUserId);
    const rows = await this.findConflicts(
      this.prisma,
      restaurantId,
      businessUserId,
      date,
      startTime,
      endTime,
      excludeShiftId,
    );
    return ScheduleService.conflictsOf(rows);
  }

  private async findConflicts(
    db: Db,
    restaurantId: string,
    businessUserId: string,
    date: Date,
    startTime: string,
    endTime: string,
    excludeShiftId?: string,
  ): Promise<ShiftRow[]> {
    // `Shift.date` is a DATE column, so Prisma hands it back at UTC midnight
    // and the day arithmetic below is exact.
    const anchor = new Date(date);
    anchor.setUTCHours(0, 0, 0, 0);

    // A shift that crosses midnight belongs to two calendar days while being
    // stored under one, so the neighbouring dates have to be considered too.
    // Querying only `anchor` meant a 22:00-02:00 Monday shift was never even
    // compared against a 00:00-06:00 Tuesday one — the pair that overlaps most
    // obviously was the pair the query could not see.
    const from = new Date(anchor.getTime() - DAY_MS);
    const to = new Date(anchor.getTime() + DAY_MS);

    const existingShifts: ShiftRow[] = await db.shift.findMany({
      where: {
        restaurantId,
        businessUserId,
        status: { not: 'cancelled' },
        date: { gte: from, lte: to },
        ...(excludeShiftId ? { NOT: { id: excludeShiftId } } : {}),
      },
    });

    return existingShifts.filter((shift) => {
      const offsetDays = Math.round(
        (shift.date.getTime() - anchor.getTime()) / DAY_MS,
      );
      if (this.shiftWindow(shift.startTime, shift.endTime) === null) {
        this.logger.warn(
          `Shift ${shift.id} has no usable window ("${shift.startTime}"-"${shift.endTime}" is unreadable or zero-length) and was skipped by conflict detection`,
        );
        return false;
      }
      return this.timesOverlap(
        startTime,
        endTime,
        shift.startTime,
        shift.endTime,
        offsetDays,
      );
    });
  }

  // ============ LEAVE REQUEST METHODS ============

  async createLeaveRequest(
    restaurantId: string,
    businessUserId: string,
    dto: CreateLeaveRequestDto,
    actorUserId?: string,
    context?: AuditContext,
  ): Promise<LeaveRequestDto> {
    const startDate = parseDateKey(dto.startDate, 'startDate');
    const endDate = parseDateKey(dto.endDate, 'endDate');

    if (endDate < startDate) {
      throw new BadRequestException('End date must be on or after start date');
    }
    // The member id reaches here from the guard (web) or from the caller (MCP
    // `create-leave-request`), so check it belongs to this business: without
    // it a key for business A could file leave against business B's member.
    await this.assertActiveMember(this.prisma, restaurantId, businessUserId);

    const leaveRequest = await this.prisma.leaveRequest.create({
      data: {
        restaurantId,
        businessUserId,
        type: dto.type,
        startDate,
        endDate,
        reason: dto.reason,
        status: 'pending',
      },
      include: { businessUser: { select: MEMBER_SELECT } },
    });

    await this.auditLogService.create(
      restaurantId,
      actorUserId ?? leaveRequest.businessUser.user.id,
      'CREATE_LEAVE_REQUEST',
      'schedule',
      leaveRequest.id,
      {
        businessUserId,
        type: dto.type,
        startDate: dateKeyOf(startDate),
        endDate: dateKeyOf(endDate),
        hasReason: !!dto.reason,
      },
      context,
    );

    return this.toLeaveDto(leaveRequest);
  }

  async approveLeaveRequest(
    id: string,
    restaurantId: string,
    approvedBy: string,
    context?: AuditContext,
  ): Promise<LeaveRequestDto> {
    return this.decideLeave(id, restaurantId, approvedBy, 'approved', context);
  }

  async rejectLeaveRequest(
    id: string,
    restaurantId: string,
    approvedBy: string,
    context?: AuditContext,
  ): Promise<LeaveRequestDto> {
    return this.decideLeave(id, restaurantId, approvedBy, 'rejected', context);
  }

  /**
   * Approve or reject (BE-TEAM-25): never one's own request, and only while
   * pending, decided by a conditional update so a double approve is a 409
   * rather than a second write.
   */
  private async decideLeave(
    id: string,
    restaurantId: string,
    deciderUserId: string,
    status: 'approved' | 'rejected',
    context?: AuditContext,
  ): Promise<LeaveRequestDto> {
    const leave = await this.prisma.leaveRequest.findFirst({
      where: { id, restaurantId },
      select: { id: true, businessUser: { select: { userId: true } } },
    });
    if (!leave) {
      throw new NotFoundException(`Leave request with ID ${id} not found`);
    }
    if (leave.businessUser.userId === deciderUserId) {
      throw new ForbiddenException({
        code: 'LEAVE_SELF_APPROVAL',
        message: 'You cannot approve or reject your own leave request.',
      });
    }

    const { count } = await this.prisma.leaveRequest.updateMany({
      where: { id, restaurantId, status: 'pending' },
      data: { status, approvedBy: deciderUserId, approvedAt: new Date() },
    });
    const updated = await this.prisma.leaveRequest.findFirst({
      where: { id, restaurantId },
      include: { businessUser: { select: MEMBER_SELECT } },
    });
    if (!updated) {
      throw new NotFoundException(`Leave request with ID ${id} not found`);
    }
    if (count === 0) {
      throw ScheduleService.leaveNotPending(updated.status);
    }

    await this.auditLogService.create(
      restaurantId,
      deciderUserId,
      status === 'approved' ? 'APPROVE_LEAVE_REQUEST' : 'REJECT_LEAVE_REQUEST',
      'schedule',
      id,
      { before: { status: 'pending' }, after: { status } },
      context,
    );
    return this.toLeaveDto(updated);
  }

  private static leaveNotPending(current: string): ConflictException {
    return new ConflictException({
      code: 'LEAVE_NOT_PENDING',
      message: `This leave request is already ${current}.`,
      details: { status: current },
    });
  }

  /**
   * The requester withdraws their own pending request (BE-TEAM-25). Someone
   * else's request is a 404: it isn't theirs to see from this route.
   */
  async cancelLeaveRequest(
    id: string,
    restaurantId: string,
    businessUserId: string,
    actorUserId: string,
    context?: AuditContext,
  ): Promise<LeaveRequestDto> {
    const own = await this.prisma.leaveRequest.findFirst({
      where: { id, restaurantId, businessUserId },
      select: { id: true },
    });
    if (!own) {
      throw new NotFoundException(`Leave request with ID ${id} not found`);
    }
    const { count } = await this.prisma.leaveRequest.updateMany({
      where: { id, restaurantId, businessUserId, status: 'pending' },
      data: { status: 'cancelled' },
    });
    const updated = await this.prisma.leaveRequest.findFirst({
      where: { id, restaurantId },
      include: { businessUser: { select: MEMBER_SELECT } },
    });
    if (!updated) {
      throw new NotFoundException(`Leave request with ID ${id} not found`);
    }
    if (count === 0) throw ScheduleService.leaveNotPending(updated.status);

    await this.auditLogService.create(
      restaurantId,
      actorUserId,
      'CANCEL_LEAVE_REQUEST',
      'schedule',
      id,
      { before: { status: 'pending' }, after: { status: 'cancelled' } },
      context,
    );
    return this.toLeaveDto(updated);
  }

  /**
   * Leave requests. `startDate`/`endDate` are an *overlap* window: a request
   * is included when any of its days fall inside it, so leave that began
   * before the range but runs into it is not missed (BE-TEAM-25).
   */
  async getLeaveRequests(
    restaurantId: string,
    options?: {
      businessUserId?: string;
      status?: string;
      startDate?: Date;
      endDate?: Date;
    },
  ): Promise<LeaveRequestDto[]> {
    const where: Prisma.LeaveRequestWhereInput = { restaurantId };

    if (options?.businessUserId) where.businessUserId = options.businessUserId;
    if (options?.status) where.status = options.status;
    if (options?.endDate) where.startDate = { lte: options.endDate };
    if (options?.startDate) where.endDate = { gte: options.startDate };

    const rows = await this.prisma.leaveRequest.findMany({
      where,
      include: { businessUser: { select: MEMBER_SELECT } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => this.toLeaveDto(r));
  }

  // ============ OVERTIME REPORT ============

  async getOvertimeReport(
    restaurantId: string,
    startDate: Date,
    endDate: Date,
  ): Promise<OvertimeReportDto> {
    const overtimeLogs = await this.prisma.overtimeLog.findMany({
      where: {
        restaurantId,
        shift: { date: { gte: startDate, lte: endDate } },
      },
      include: {
        businessUser: { select: MEMBER_SELECT },
        shift: {
          select: { id: true, date: true, startTime: true, endTime: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const staffMap = new Map<
      string,
      OvertimeReportDto['staffOvertime'][number]
    >();

    for (const log of overtimeLogs) {
      let entry = staffMap.get(log.businessUserId);
      if (!entry) {
        entry = {
          businessUserId: log.businessUserId,
          businessUser: log.businessUser,
          totalExtraMinutes: 0,
          totalExtraHours: 0,
          entries: [],
        };
        staffMap.set(log.businessUserId, entry);
      }
      entry.totalExtraMinutes += log.extraMinutes;
      entry.entries.push({
        id: log.id,
        shift: { ...log.shift, date: dateKeyOf(log.shift.date) },
        extraMinutes: log.extraMinutes,
        rate: log.rate === null ? null : log.rate.toString(),
        approved: log.approved,
      });
    }

    const report = [...staffMap.values()].map((r) => ({
      ...r,
      totalExtraHours: Math.round((r.totalExtraMinutes / 60) * 100) / 100,
    }));

    return {
      startDate: dateKeyOf(startDate),
      endDate: dateKeyOf(endDate),
      totalOvertimeMinutes: report.reduce(
        (sum, r) => sum + r.totalExtraMinutes,
        0,
      ),
      staffOvertime: report,
    };
  }

  // ============ PRIVATE HELPERS ============

  /**
   * A shift as a half-open `[start, end)` window in minutes, measured from the
   * midnight of whichever day the caller is anchoring on.
   *
   * `offsetDays` places a shift belonging to a neighbouring date onto that same
   * timeline, which is what makes an overnight shift comparable to the one that
   * follows it the next morning.
   *
   * Returns `null` rather than a window for input it cannot read. `startTime`
   * and `endTime` are `@Matches(/^([01]\d|2[0-3]):[0-5]\d$/)` on the DTO, so a
   * row that fails here was not written through the API — a seed, a migration,
   * or direct SQL. Skipping it is the lesser evil (treating it as a conflict
   * would permanently block every future shift for that person), but the caller
   * logs it, because the previous behaviour was to produce `NaN`, compare it,
   * and silently report no conflict at all.
   */
  private shiftWindow(
    startTime: string,
    endTime: string,
    offsetDays = 0,
  ): MinuteWindow | null {
    const start = minutesOfDay(startTime);
    const end = minutesOfDay(endTime);
    if (start === null || end === null) return null;

    // Equal endpoints are a zero-length shift, not a 24-hour one. Reading
    // `09:00`-`09:00` as a full day would make it collide with everything on
    // the roster on the strength of what is almost certainly a typo.
    if (start === end) return null;

    const base = offsetDays * MINUTES_PER_DAY;
    // An end at or before the start means the shift runs past its own midnight:
    // 22:00-02:00 is [1320, 1560), not the empty backwards interval that the
    // raw numbers describe.
    return {
      start: base + start,
      end: base + (end < start ? end + MINUTES_PER_DAY : end),
    };
  }

  /**
   * Whether two shifts occupy any of the same time.
   *
   * This used to compare raw `h * 60 + m` values, which broke on exactly the
   * shifts a roster most needs to catch. For an overnight shift the end lands
   * numerically *before* the start (22:00 = 1320, 02:00 = 120), so
   * `startA < endB && startB < endA` was false against nearly everything and
   * the answer was "no conflict" — including against an identical copy of
   * itself. A closing shift could be double-booked without a word.
   *
   * `offsetDaysB` is how many whole days B's own date sits after A's.
   */
  private timesOverlap(
    startA: string,
    endA: string,
    startB: string,
    endB: string,
    offsetDaysB = 0,
  ): boolean {
    const a = this.shiftWindow(startA, endA);
    const b = this.shiftWindow(startB, endB, offsetDaysB);
    if (!a || !b) return false;

    // Half-open, so touching endpoints do not overlap: a shift ending at 17:00
    // and one starting at 17:00 are a handover, not a clash.
    return a.start < b.end && b.start < a.end;
  }
}
