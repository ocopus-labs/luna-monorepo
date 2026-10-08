import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma, type StaffShift } from '@prisma/client';
import {
  CLOCK_AUTO_CLOSE_HOURS,
  CLOCK_CORRECTION_MAX_HOURS,
  getRoleRank,
  isOwnerRole,
  manageRefusal,
  USER_ROLES,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
// Direct imports, not the `src/lib/common` barrel: the barrel re-exports the
// ESM-only Better Auth decorators, which the Jest transform can't load.
import { AuditLogService } from 'src/lib/common/services/audit-log.service';
import type { AuditContext } from 'src/lib/common/services/audit-log.service';
import { franchiseRoleForBusiness } from 'src/lib/common/utils/business-membership.util';
import { CronLock } from 'src/lib/locks/distributed-lock';
import type { ClockShiftDto, CurrentClockResponseDto } from './dto';

/** The caller of a clock route: who, their role here, and their membership row. */
export interface ClockActor {
  userId: string;
  role: string;
  /** Absent for franchise-fallback access (no membership row here). */
  businessUserId?: string;
}

/** How a clock shift was closed (`StaffShift.closedReason`). */
export type ClockCloseReason =
  'clock_out' | 'auto' | 'suspended' | 'removed' | 'corrected';

const HOUR_MS = 60 * 60 * 1000;
const AUTO_CLOSE_MS = CLOCK_AUTO_CLOSE_HOURS * HOUR_MS;
const NOTICE_WINDOW_MS = 7 * 24 * HOUR_MS;
const HISTORY_MAX_RANGE_MS = 62 * 24 * HOUR_MS;
const MANAGER_RANK = getRoleRank(USER_ROLES.MANAGER);

type ShiftRow = StaffShift & {
  user?: { id: string; name: string | null; image: string | null } | null;
};

const minutesBetween = (from: Date, to: Date) =>
  Math.max(0, Math.round((to.getTime() - from.getTime()) / 60000));

/**
 * The time clock (PRD 11 §5.5, team-brief §6): clock in / out from the shell,
 * on-duty now, attendance history and managers' corrections.
 *
 *  - One open shift per member is enforced by a partial unique index
 *    (`staff_shifts_one_open_per_member`), so a double tap creates one row and
 *    the second gets 409 `SHIFT_ALREADY_OPEN` (BE-TEAM-12).
 *  - A shift open longer than `CLOCK_AUTO_CLOSE_HOURS` (16) is closed at
 *    start + 16 h and flagged `autoClosed` — by a sweep every 10 minutes and
 *    lazily whenever that member or the on-duty list is read (BE-TEAM-15, D7).
 *  - Every clock event and correction is audited; notes and correction
 *    reasons stay on the row, never in the audit details (BE-TEAM-27).
 */
@Injectable()
export class TeamClockService {
  private readonly logger = new Logger(TeamClockService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
  ) {}

  private requireMembership(actor: ClockActor): string {
    if (!actor.businessUserId) {
      throw new ForbiddenException({
        code: 'TEAM_NO_MEMBERSHIP',
        message:
          'Clocking in needs a membership of this location. Franchise access alone has none here.',
      });
    }
    return actor.businessUserId;
  }

  // ── Clock in / out ───────────────────────────────────────────────────

  async clockIn(
    restaurantId: string,
    actor: ClockActor,
    context?: AuditContext,
  ): Promise<ClockShiftDto> {
    const businessUserId = this.requireMembership(actor);
    // A forgotten shift from yesterday shouldn't block today's clock-in.
    await this.autoCloseStaleFor(restaurantId, actor.userId);

    let shift: StaffShift;
    try {
      shift = await this.prisma.staffShift.create({
        data: { restaurantId, userId: actor.userId, status: 'active' },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'SHIFT_ALREADY_OPEN',
          message: "You're already clocked in.",
        });
      }
      throw error;
    }

    await this.auditLogService.create(
      restaurantId,
      actor.userId,
      'CLOCK_IN',
      'staff_shift',
      shift.id,
      { businessUserId },
      context,
    );
    return this.present(shift, { own: true, manager: false }, businessUserId);
  }

  async clockOut(
    restaurantId: string,
    actor: ClockActor,
    notes: string | undefined,
    context?: AuditContext,
  ): Promise<ClockShiftDto> {
    const open = await this.prisma.staffShift.findFirst({
      where: { restaurantId, userId: actor.userId, status: 'active' },
    });
    if (!open) throw this.noOpenShift();

    const now = new Date();
    const overdue = now.getTime() - open.clockInAt.getTime() > AUTO_CLOSE_MS;
    // Past the cap, clocking out closes it at the cap and flags it, exactly as
    // the sweep would have: 20 hours on the clock is never recorded as worked.
    const clockOutAt = overdue
      ? new Date(open.clockInAt.getTime() + AUTO_CLOSE_MS)
      : now;
    const reason: ClockCloseReason = overdue ? 'auto' : 'clock_out';

    // Conditional on still being open: a second tap finds count 0.
    const closed = await this.prisma.staffShift.updateMany({
      where: { id: open.id, restaurantId, status: 'active' },
      data: {
        status: 'completed',
        clockOutAt,
        durationMins: minutesBetween(open.clockInAt, clockOutAt),
        notes: notes?.trim() || null,
        closedReason: reason,
        autoClosed: overdue,
      },
    });
    if (closed.count === 0) throw this.noOpenShift();

    const shift = await this.prisma.staffShift.findFirstOrThrow({
      where: { id: open.id, restaurantId },
    });
    await this.auditLogService.create(
      restaurantId,
      actor.userId,
      overdue ? 'CLOCK_AUTO_CLOSE' : 'CLOCK_OUT',
      'staff_shift',
      shift.id,
      { durationMins: shift.durationMins, hasNotes: !!shift.notes },
      context,
    );
    return this.present(
      shift,
      { own: true, manager: false },
      actor.businessUserId ?? null,
    );
  }

  private noOpenShift(): ConflictException {
    return new ConflictException({
      code: 'NO_OPEN_SHIFT',
      message: "You're not clocked in.",
    });
  }

  async getCurrent(
    restaurantId: string,
    actor: ClockActor,
  ): Promise<CurrentClockResponseDto> {
    await this.autoCloseStaleFor(restaurantId, actor.userId);
    const since = new Date(Date.now() - NOTICE_WINDOW_MS);
    const [open, notice] = await Promise.all([
      this.prisma.staffShift.findFirst({
        where: { restaurantId, userId: actor.userId, status: 'active' },
      }),
      this.prisma.staffShift.findFirst({
        where: {
          restaurantId,
          userId: actor.userId,
          autoClosed: true,
          editedAt: null,
          clockInAt: { gte: since },
        },
        orderBy: { clockInAt: 'desc' },
      }),
    ]);
    const viewer = { own: true, manager: false };
    const memberId = actor.businessUserId ?? null;
    return {
      shift: open ? this.present(open, viewer, memberId) : null,
      autoClosedNotice: notice ? this.present(notice, viewer, memberId) : null,
    };
  }

  /** The caller's own latest entries (the clock popover's "Your last 5 shifts"). */
  async getMine(
    restaurantId: string,
    actor: ClockActor,
    limit = 5,
  ): Promise<{ shifts: ClockShiftDto[]; total: number }> {
    const where = { restaurantId, userId: actor.userId };
    const [rows, total] = await Promise.all([
      this.prisma.staffShift.findMany({
        where,
        orderBy: { clockInAt: 'desc' },
        take: limit,
      }),
      this.prisma.staffShift.count({ where }),
    ]);
    const viewer = { own: true, manager: false };
    const editors = await this.editorNames(rows);
    return {
      shifts: rows.map((r) =>
        this.present(r, viewer, actor.businessUserId ?? null, editors),
      ),
      total,
    };
  }

  // ── Managers: on duty, history, corrections ──────────────────────────

  /** Who is clocked in now (BE-TEAM-13). */
  async getActive(restaurantId: string) {
    await this.autoCloseStaleFor(restaurantId);
    const rows = await this.prisma.staffShift.findMany({
      where: { restaurantId, status: 'active' },
      include: { user: { select: { id: true, name: true, image: true } } },
      orderBy: { clockInAt: 'asc' },
    });
    const memberIds = await this.membershipIds(
      restaurantId,
      rows.map((r) => r.userId),
    );
    return {
      count: rows.length,
      shifts: rows.map((r) => ({
        shiftId: r.id,
        businessUserId: memberIds.get(r.userId) ?? null,
        userId: r.userId,
        name: r.user?.name ?? null,
        image: r.user?.image ?? null,
        clockInAt: r.clockInAt,
      })),
    };
  }

  async countActive(restaurantId: string): Promise<number> {
    return this.prisma.staffShift.count({
      where: { restaurantId, status: 'active' },
    });
  }

  /** Attendance history (BE-TEAM-14): by start time in `[from, to)`. */
  async getHistory(
    restaurantId: string,
    filters: {
      from?: string;
      to?: string;
      businessUserId?: string;
      userId?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<{ shifts: ClockShiftDto[]; total: number }> {
    const from = filters.from ? new Date(filters.from) : undefined;
    const to = filters.to ? new Date(filters.to) : undefined;
    if (from && to) {
      if (to <= from) {
        throw new BadRequestException('`to` must be after `from`.');
      }
      if (to.getTime() - from.getTime() > HISTORY_MAX_RANGE_MS) {
        throw new BadRequestException('A history range is at most 62 days.');
      }
    }

    let userId = filters.userId;
    if (filters.businessUserId) {
      const member = await this.prisma.businessUser.findFirst({
        where: { id: filters.businessUserId, restaurantId },
        select: { userId: true },
      });
      if (!member) throw new NotFoundException('Team member not found');
      userId = member.userId;
    }

    const where: Prisma.StaffShiftWhereInput = {
      restaurantId,
      ...(userId ? { userId } : {}),
      ...(from || to
        ? {
            clockInAt: {
              ...(from ? { gte: from } : {}),
              ...(to ? { lt: to } : {}),
            },
          }
        : {}),
    };
    if (from || to) await this.autoCloseStaleFor(restaurantId);

    const limit = filters.limit ?? 100;
    const [rows, total] = await Promise.all([
      this.prisma.staffShift.findMany({
        where,
        include: { user: { select: { id: true, name: true, image: true } } },
        orderBy: { clockInAt: 'desc' },
        take: limit,
        skip: filters.offset ?? 0,
      }),
      this.prisma.staffShift.count({ where }),
    ]);

    const [memberIds, editors] = await Promise.all([
      this.membershipIds(
        restaurantId,
        rows.map((r) => r.userId),
      ),
      this.editorNames(rows),
    ]);
    const viewer = { own: false, manager: true };
    return {
      shifts: rows.map((r) =>
        this.present(r, viewer, memberIds.get(r.userId) ?? null, editors),
      ),
      total,
    };
  }

  /**
   * A manager corrects a clock entry (BE-TEAM-15): never their own, never a
   * more senior member's; times plus a required reason; audited before and
   * after. The first correction's original times are kept.
   */
  async correct(
    restaurantId: string,
    shiftId: string,
    dto: { clockInAt?: string; clockOutAt?: string; reason: string },
    actor: ClockActor,
    context?: AuditContext,
  ): Promise<ClockShiftDto> {
    const shift = await this.prisma.staffShift.findFirst({
      where: { id: shiftId, restaurantId },
    });
    if (!shift) throw new NotFoundException('Clock entry not found');

    if (shift.userId === actor.userId) {
      throw new ForbiddenException({
        code: 'CLOCK_SELF_CORRECTION',
        message:
          'Ask another manager or an owner to correct your own clock entry.',
      });
    }

    const member = await this.prisma.businessUser.findFirst({
      where: { restaurantId, userId: shift.userId },
      select: { id: true, role: true },
    });
    if (!member && !isOwnerRole(actor.role)) {
      // No membership row to rank (legacy or franchise-only data): owners only.
      throw new ForbiddenException({
        code: 'TEAM_OWNER_REQUIRED',
        message: 'Only an owner can correct this clock entry.',
      });
    }
    if (member) {
      const franchiseRole = await franchiseRoleForBusiness(
        this.prisma,
        shift.userId,
        restaurantId,
      );
      const refusal = manageRefusal(
        actor,
        { userId: shift.userId, role: member.role, franchiseRole },
        'status',
      );
      if (refusal) {
        throw new ForbiddenException(
          refusal === 'TEAM_OWNER_REQUIRED'
            ? {
                code: 'TEAM_OWNER_REQUIRED',
                message: "Only an owner can correct a manager's clock entry.",
              }
            : {
                code: 'TEAM_TARGET_SENIOR',
                message:
                  "You can't correct a more senior member's clock entry.",
              },
        );
      }
    }

    const clockInAt = dto.clockInAt ? new Date(dto.clockInAt) : shift.clockInAt;
    const clockOutAt = dto.clockOutAt
      ? new Date(dto.clockOutAt)
      : shift.clockOutAt;
    if (!clockOutAt) {
      throw new ConflictException({
        code: 'CLOCK_SHIFT_OPEN',
        message: 'This shift is still open: give a clock-out time.',
      });
    }
    const now = Date.now();
    const length = clockOutAt.getTime() - clockInAt.getTime();
    if (
      length <= 0 ||
      clockOutAt.getTime() > now + 60_000 ||
      length > CLOCK_CORRECTION_MAX_HOURS * HOUR_MS
    ) {
      throw new BadRequestException({
        code: 'CLOCK_CORRECTION_INVALID',
        message: `A clock entry must end after it starts, not in the future, and last at most ${CLOCK_CORRECTION_MAX_HOURS} hours.`,
      });
    }

    const updated = await this.prisma.staffShift.update({
      where: { id: shift.id },
      data: {
        status: 'completed',
        clockInAt,
        clockOutAt,
        durationMins: minutesBetween(clockInAt, clockOutAt),
        closedReason:
          shift.status === 'active' ? 'corrected' : shift.closedReason,
        editedByUserId: actor.userId,
        editedAt: new Date(),
        editReason: dto.reason.trim(),
        originalClockInAt: shift.originalClockInAt ?? shift.clockInAt,
        originalClockOutAt: shift.editedAt
          ? shift.originalClockOutAt
          : shift.clockOutAt,
      },
      include: { user: { select: { id: true, name: true, image: true } } },
    });

    await this.auditLogService.create(
      restaurantId,
      actor.userId,
      'CORRECT_CLOCK',
      'staff_shift',
      shift.id,
      {
        memberUserId: shift.userId,
        before: {
          clockInAt: shift.clockInAt.toISOString(),
          clockOutAt: shift.clockOutAt?.toISOString() ?? null,
          durationMins: shift.durationMins,
        },
        after: {
          clockInAt: clockInAt.toISOString(),
          clockOutAt: clockOutAt.toISOString(),
          durationMins: updated.durationMins,
        },
      },
      context,
    );

    const editors = await this.editorNames([updated]);
    return this.present(
      updated,
      { own: false, manager: true },
      member?.id ?? null,
      editors,
    );
  }

  // ── Membership changes and the sweep ─────────────────────────────────

  /**
   * Close a member's open shift now because their membership changed
   * (suspend, remove, leave; BE-TEAM-11). Takes the transaction client of the
   * membership change. Returns the closed shift's id, if any.
   */
  async closeOpenFor(
    tx: Prisma.TransactionClient,
    restaurantId: string,
    userId: string,
    reason: Extract<ClockCloseReason, 'suspended' | 'removed'>,
  ): Promise<string | null> {
    const open = await tx.staffShift.findFirst({
      where: { restaurantId, userId, status: 'active' },
    });
    if (!open) return null;
    const now = new Date();
    const overdue = now.getTime() - open.clockInAt.getTime() > AUTO_CLOSE_MS;
    const clockOutAt = overdue
      ? new Date(open.clockInAt.getTime() + AUTO_CLOSE_MS)
      : now;
    await tx.staffShift.updateMany({
      where: { id: open.id, restaurantId, status: 'active' },
      data: {
        status: 'completed',
        clockOutAt,
        durationMins: minutesBetween(open.clockInAt, clockOutAt),
        closedReason: overdue ? 'auto' : reason,
        autoClosed: overdue,
      },
    });
    return open.id;
  }

  /**
   * Close one business's shifts open longer than the cap, at start + cap,
   * flagged (optionally one member's). The tenant id is required, so a lazy
   * call can never sweep every business by mistake.
   */
  async autoCloseStaleFor(
    restaurantId: string,
    userId?: string,
  ): Promise<number> {
    if (!restaurantId) throw new Error('autoCloseStaleFor needs a business');
    return this.closeStale(restaurantId, userId ?? null);
  }

  /** The cron's sweep across every business. */
  async sweepAllStale(): Promise<number> {
    return this.closeStale(null, null);
  }

  private async closeStale(
    restaurantId: string | null,
    userId: string | null,
  ): Promise<number> {
    const hours = CLOCK_AUTO_CLOSE_HOURS;
    const rows = await this.prisma.$queryRaw<
      { id: string; restaurant_id: string; user_id: string }[]
    >`
      UPDATE "staff_shifts"
      SET "status" = 'completed',
          "clock_out_at" = "clock_in_at" + make_interval(hours => ${hours}::int),
          "duration_mins" = ${hours * 60}::int,
          "auto_closed" = true,
          "closed_reason" = 'auto',
          "updated_at" = CURRENT_TIMESTAMP
      WHERE "status" = 'active'
        AND "clock_in_at" < CURRENT_TIMESTAMP - make_interval(hours => ${hours}::int)
        AND (${restaurantId}::text IS NULL OR "restaurant_id" = ${restaurantId}::text)
        AND (${userId}::text IS NULL OR "user_id" = ${userId}::text)
      RETURNING "id", "restaurant_id", "user_id"`;
    for (const row of rows) {
      await this.auditLogService.create(
        row.restaurant_id,
        null,
        'CLOCK_AUTO_CLOSE',
        'staff_shift',
        row.id,
        { memberUserId: row.user_id, hours },
      );
    }
    if (rows.length > 0) {
      this.logger.log(
        `Auto-closed ${rows.length} clock shift(s) open > ${hours} h`,
      );
    }
    return rows.length;
  }

  @Cron('*/10 * * * *')
  @CronLock('team:clock-auto-close')
  async sweepStaleShifts(): Promise<void> {
    await this.sweepAllStale();
  }

  // ── Presentation ─────────────────────────────────────────────────────

  private async membershipIds(
    restaurantId: string,
    userIds: string[],
  ): Promise<Map<string, string>> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return new Map();
    const rows = await this.prisma.businessUser.findMany({
      where: { restaurantId, userId: { in: unique } },
      select: { id: true, userId: true },
    });
    return new Map(rows.map((r) => [r.userId, r.id]));
  }

  private async editorNames(
    rows: StaffShift[],
  ): Promise<Map<string, string | null>> {
    const ids = [
      ...new Set(
        rows.map((r) => r.editedByUserId).filter((x): x is string => !!x),
      ),
    ];
    if (ids.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  present(
    row: ShiftRow,
    viewer: { own: boolean; manager: boolean },
    businessUserId: string | null,
    editors: Map<string, string | null> = new Map(),
  ): ClockShiftDto {
    const showNotes = viewer.own || viewer.manager;
    return {
      id: row.id,
      userId: row.userId,
      businessUserId,
      status: row.status,
      clockInAt: row.clockInAt,
      clockOutAt: row.clockOutAt,
      durationMins: row.durationMins,
      ...(showNotes ? { notes: row.notes } : {}),
      closedReason: row.closedReason,
      autoClosed: row.autoClosed,
      edited: !!row.editedAt,
      editedAt: row.editedAt,
      editedBy: row.editedByUserId
        ? {
            id: row.editedByUserId,
            name: editors.get(row.editedByUserId) ?? null,
          }
        : null,
      ...(viewer.manager ? { editReason: row.editReason } : {}),
      originalClockInAt: row.originalClockInAt,
      originalClockOutAt: row.originalClockOutAt,
      ...(row.user
        ? {
            user: {
              id: row.user.id,
              name: row.user.name,
              image: row.user.image,
            },
          }
        : {}),
    };
  }
}

/** True when `role` sees everyone's clock entries (MANAGER and above). */
export const isClockManager = (role: string) =>
  getRoleRank(role) >= MANAGER_RANK;
