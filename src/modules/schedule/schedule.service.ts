import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
// Imported directly rather than through the `src/lib/common` barrel: that
// barrel re-exports the ESM-only Better Auth decorators, which the Jest
// transform cannot load.
import { minutesOfDay } from 'src/lib/common/utils/date.util';
import type { MinuteWindow } from 'src/lib/common/utils/business-hours.util';
import {
  CreateShiftTemplateDto,
  CreateShiftDto,
  CreateLeaveRequestDto,
} from './dto';

const MINUTES_PER_DAY = 1440;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ScheduleService {
  private readonly logger = new Logger(ScheduleService.name);

  constructor(private prisma: PrismaService) {}

  // ============ SHIFT TEMPLATE METHODS ============

  async createShiftTemplate(
    restaurantId: string,
    dto: CreateShiftTemplateDto,
    userId: string,
  ) {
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

    this.logger.log(
      `Shift template "${template.name}" created for business ${restaurantId}`,
    );

    return template;
  }

  async getShiftTemplates(restaurantId: string) {
    return this.prisma.shiftTemplate.findMany({
      where: { restaurantId },
      orderBy: { name: 'asc' },
    });
  }

  // ============ SHIFT METHODS ============

  async createShift(restaurantId: string, dto: CreateShiftDto, userId: string) {
    const shiftDate = new Date(dto.date);

    // Check for conflicts
    const conflicts = await this.detectConflicts(
      restaurantId,
      dto.businessUserId,
      shiftDate,
      dto.startTime,
      dto.endTime,
    );

    if (conflicts.length > 0) {
      throw new ConflictException(
        'Shift conflicts with existing schedule: ' +
          conflicts
            .map((c) => `${c.startTime}-${c.endTime} on ${c.date}`)
            .join(', '),
      );
    }

    // Validate template if provided
    if (dto.templateId) {
      const template = await this.prisma.shiftTemplate.findFirst({
        where: { id: dto.templateId, restaurantId },
      });
      if (!template) {
        throw new NotFoundException(
          `Shift template with ID ${dto.templateId} not found`,
        );
      }
    }

    const shift = await this.prisma.shift.create({
      data: {
        restaurantId,
        businessUserId: dto.businessUserId,
        templateId: dto.templateId,
        date: shiftDate,
        startTime: dto.startTime,
        endTime: dto.endTime,
        breakMinutes: dto.breakMinutes ?? 0,
        notes: dto.notes,
        createdBy: userId,
      },
      include: {
        businessUser: {
          select: { id: true, user: { select: { name: true, email: true } } },
        },
        template: true,
      },
    });

    this.logger.log(
      `Shift created for user ${dto.businessUserId} on ${dto.date} in business ${restaurantId}`,
    );

    return shift;
  }

  async bulkCreateShifts(
    restaurantId: string,
    shifts: CreateShiftDto[],
    userId: string,
  ) {
    const results: any[] = [];
    const errors: { index: number; error: string }[] = [];

    for (let i = 0; i < shifts.length; i++) {
      try {
        const shift = await this.createShift(restaurantId, shifts[i], userId);
        results.push(shift);
      } catch (error) {
        errors.push({
          index: i,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    this.logger.log(
      `Bulk shift creation: ${results.length} created, ${errors.length} failed for business ${restaurantId}`,
    );

    return { created: results, errors };
  }

  async getRoster(restaurantId: string, startDate: Date, endDate: Date) {
    const shifts = await this.prisma.shift.findMany({
      where: {
        restaurantId,
        date: {
          gte: startDate,
          lte: endDate,
        },
      },
      include: {
        businessUser: {
          select: {
            id: true,
            role: true,
            user: { select: { id: true, name: true, email: true } },
          },
        },
        template: { select: { id: true, name: true, color: true } },
      },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    });

    // Group shifts by staff member, then by date
    const rosterMap = new Map<
      string,
      {
        businessUser: any;
        shifts: Map<string, any[]>;
      }
    >();

    for (const shift of shifts) {
      const userId = shift.businessUserId;
      if (!rosterMap.has(userId)) {
        rosterMap.set(userId, {
          businessUser: shift.businessUser,
          shifts: new Map(),
        });
      }

      const dateKey = shift.date.toISOString().split('T')[0];
      const userEntry = rosterMap.get(userId);
      if (!userEntry.shifts.has(dateKey)) {
        userEntry.shifts.set(dateKey, []);
      }
      userEntry.shifts.get(dateKey).push({
        id: shift.id,
        startTime: shift.startTime,
        endTime: shift.endTime,
        breakMinutes: shift.breakMinutes,
        status: shift.status,
        notes: shift.notes,
        template: shift.template,
      });
    }

    // Convert to serializable structure
    const roster = Array.from(rosterMap.entries()).map(
      ([businessUserId, entry]) => ({
        businessUserId,
        businessUser: entry.businessUser,
        days: Object.fromEntries(entry.shifts),
      }),
    );

    return roster;
  }

  async detectConflicts(
    restaurantId: string,
    businessUserId: string,
    date: Date,
    startTime: string,
    endTime: string,
    excludeShiftId?: string,
  ) {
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

    const existingShifts = await this.prisma.shift.findMany({
      where: {
        restaurantId,
        businessUserId,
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
  ) {
    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);

    if (endDate < startDate) {
      throw new BadRequestException('End date must be on or after start date');
    }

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
      include: {
        businessUser: {
          select: {
            id: true,
            user: { select: { name: true, email: true } },
          },
        },
      },
    });

    this.logger.log(
      `Leave request created by user ${businessUserId} for ${dto.startDate} - ${dto.endDate}`,
    );

    return leaveRequest;
  }

  async approveLeaveRequest(
    id: string,
    restaurantId: string,
    approvedBy: string,
  ) {
    const leaveRequest = await this.prisma.leaveRequest.findFirst({
      where: { id, restaurantId },
    });

    if (!leaveRequest) {
      throw new NotFoundException(`Leave request with ID ${id} not found`);
    }

    if (leaveRequest.status !== 'pending') {
      throw new BadRequestException(
        'Only pending leave requests can be approved',
      );
    }

    const updated = await this.prisma.leaveRequest.update({
      where: { id },
      data: {
        status: 'approved',
        approvedBy,
        approvedAt: new Date(),
      },
      include: {
        businessUser: {
          select: {
            id: true,
            user: { select: { name: true, email: true } },
          },
        },
      },
    });

    this.logger.log(`Leave request ${id} approved by ${approvedBy}`);

    return updated;
  }

  async rejectLeaveRequest(
    id: string,
    restaurantId: string,
    approvedBy: string,
  ) {
    const leaveRequest = await this.prisma.leaveRequest.findFirst({
      where: { id, restaurantId },
    });

    if (!leaveRequest) {
      throw new NotFoundException(`Leave request with ID ${id} not found`);
    }

    if (leaveRequest.status !== 'pending') {
      throw new BadRequestException(
        'Only pending leave requests can be rejected',
      );
    }

    const updated = await this.prisma.leaveRequest.update({
      where: { id },
      data: {
        status: 'rejected',
        approvedBy,
        approvedAt: new Date(),
      },
      include: {
        businessUser: {
          select: {
            id: true,
            user: { select: { name: true, email: true } },
          },
        },
      },
    });

    this.logger.log(`Leave request ${id} rejected by ${approvedBy}`);

    return updated;
  }

  async getLeaveRequests(
    restaurantId: string,
    options?: {
      businessUserId?: string;
      status?: string;
      startDate?: Date;
      endDate?: Date;
    },
  ) {
    const where: Record<string, unknown> = { restaurantId };

    if (options?.businessUserId) {
      where.businessUserId = options.businessUserId;
    }
    if (options?.status) {
      where.status = options.status;
    }
    if (options?.startDate || options?.endDate) {
      where.startDate = {};
      if (options.startDate) {
        (where.startDate as Record<string, Date>).gte = options.startDate;
      }
      if (options.endDate) {
        (where.startDate as Record<string, Date>).lte = options.endDate;
      }
    }

    return this.prisma.leaveRequest.findMany({
      where,
      include: {
        businessUser: {
          select: {
            id: true,
            role: true,
            user: { select: { id: true, name: true, email: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ============ OVERTIME REPORT ============

  async getOvertimeReport(
    restaurantId: string,
    startDate: Date,
    endDate: Date,
  ) {
    const overtimeLogs = await this.prisma.overtimeLog.findMany({
      where: {
        restaurantId,
        shift: {
          date: {
            gte: startDate,
            lte: endDate,
          },
        },
      },
      include: {
        businessUser: {
          select: {
            id: true,
            role: true,
            user: { select: { id: true, name: true, email: true } },
          },
        },
        shift: {
          select: {
            id: true,
            date: true,
            startTime: true,
            endTime: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Aggregate by staff member
    const staffMap = new Map<
      string,
      {
        businessUser: any;
        totalExtraMinutes: number;
        entries: any[];
      }
    >();

    for (const log of overtimeLogs) {
      const userId = log.businessUserId;
      if (!staffMap.has(userId)) {
        staffMap.set(userId, {
          businessUser: log.businessUser,
          totalExtraMinutes: 0,
          entries: [],
        });
      }

      const entry = staffMap.get(userId);
      entry.totalExtraMinutes += log.extraMinutes;
      entry.entries.push({
        id: log.id,
        shift: log.shift,
        extraMinutes: log.extraMinutes,
        rate: log.rate,
        approved: log.approved,
      });
    }

    const report = Array.from(staffMap.entries()).map(
      ([businessUserId, data]) => ({
        businessUserId,
        businessUser: data.businessUser,
        totalExtraMinutes: data.totalExtraMinutes,
        totalExtraHours: Math.round((data.totalExtraMinutes / 60) * 100) / 100,
        entries: data.entries,
      }),
    );

    return {
      startDate,
      endDate,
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
