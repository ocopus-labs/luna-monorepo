import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  CreateShiftTemplateDto,
  CreateShiftDto,
  CreateLeaveRequestDto,
} from './dto';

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

  async createShift(
    restaurantId: string,
    dto: CreateShiftDto,
    userId: string,
  ) {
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

  async getRoster(
    restaurantId: string,
    startDate: Date,
    endDate: Date,
  ) {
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
      const userEntry = rosterMap.get(userId)!;
      if (!userEntry.shifts.has(dateKey)) {
        userEntry.shifts.set(dateKey, []);
      }
      userEntry.shifts.get(dateKey)!.push({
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
    const dateStart = new Date(date);
    dateStart.setUTCHours(0, 0, 0, 0);
    const dateEnd = new Date(date);
    dateEnd.setUTCHours(23, 59, 59, 999);

    const existingShifts = await this.prisma.shift.findMany({
      where: {
        restaurantId,
        businessUserId,
        date: {
          gte: dateStart,
          lte: dateEnd,
        },
        ...(excludeShiftId ? { NOT: { id: excludeShiftId } } : {}),
      },
    });

    // Check for time overlaps
    return existingShifts.filter((shift) => {
      return this.timesOverlap(
        startTime,
        endTime,
        shift.startTime,
        shift.endTime,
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

      const entry = staffMap.get(userId)!;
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

  private timesOverlap(
    startA: string,
    endA: string,
    startB: string,
    endB: string,
  ): boolean {
    const toMinutes = (time: string): number => {
      const [h, m] = time.split(':').map(Number);
      return h * 60 + m;
    };

    const startAMin = toMinutes(startA);
    const endAMin = toMinutes(endA);
    const startBMin = toMinutes(startB);
    const endBMin = toMinutes(endB);

    // Two intervals overlap if one starts before the other ends
    return startAMin < endBMin && startBMin < endAMin;
  }
}
