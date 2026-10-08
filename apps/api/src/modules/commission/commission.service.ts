import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from 'src/lib/common/services/audit-log.service';
import { moneyByCurrency } from 'src/lib/common/utils/money.util';
import type { SetStaffCommissionDto } from './dto';

/**
 * Reading and configuring commission. The *earning* happens in the order
 * transaction (`OrderService.resolveCommissions` → `commission.calculator`) and
 * nothing here writes a `StaffCommission` row — a payout line exists only
 * because an order committed.
 */
@Injectable()
export class CommissionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  /**
   * Everyone's earnings over a period, one row per member.
   *
   * Totals are per-currency (`MoneyByCurrency`), not a number. A franchise can
   * run outlets in different countries, and adding a member's INR earnings to
   * their AED ones would produce a figure that is wrong in every currency —
   * the same mistake `Order.currency` exists to prevent.
   */
  async report(restaurantId: string, from: Date, to: Date) {
    if (to.getTime() <= from.getTime()) {
      throw new BadRequestException('`to` must be after `from`');
    }

    const rows = await this.prisma.staffCommission.findMany({
      // Half-open, like every other range in this codebase: `lt` on the end so
      // a row on the boundary belongs to exactly one period.
      where: { restaurantId, earnedAt: { gte: from, lt: to } },
      include: {
        businessUser: {
          select: { id: true, user: { select: { name: true, email: true } } },
        },
      },
      orderBy: [{ businessUserId: 'asc' }, { earnedAt: 'asc' }],
    });

    const byMember = new Map<string, typeof rows>();
    for (const row of rows) {
      const bucket = byMember.get(row.businessUserId);
      if (bucket) bucket.push(row);
      else byMember.set(row.businessUserId, [row]);
    }

    // Everyone currently on the team, with their rate — not just whoever
    // earned. A member who was off sick all month belongs on the report at
    // zero; omitting them reads as a bug the first time it happens.
    //
    // These rates are deliberately not on the general team-member response.
    // Every role that can list the team would then be able to read what
    // colleagues are paid; here they sit behind the payroll roles on
    // `CommissionController`, which is the only place they belong.
    const team = await this.prisma.businessUser.findMany({
      where: { restaurantId, status: 'active' },
      select: {
        id: true,
        commissionType: true,
        commissionValue: true,
        user: { select: { name: true, email: true } },
      },
      orderBy: { joinedAt: 'asc' },
    });

    const staff = team.map((member) => {
      const memberRows = byMember.get(member.id) ?? [];
      byMember.delete(member.id);
      return {
        businessUserId: member.id,
        name: member.user.name || member.user.email || 'Team member',
        commissionType: member.commissionType,
        commissionValue:
          member.commissionValue == null
            ? null
            : Number(member.commissionValue),
        total: moneyByCurrency(memberRows),
        /** What the rates were applied to, so a report can show an effective %. */
        basis: moneyByCurrency(
          memberRows.map((row) => ({
            currency: row.currency,
            amount: row.basisAmount,
          })),
        ),
        lineCount: memberRows.length,
      };
    });

    // Anyone left earned in this period but has since been suspended or
    // removed. They are still owed the money, so they stay on the report.
    for (const memberRows of byMember.values()) {
      const first = memberRows[0];
      staff.push({
        businessUserId: first.businessUserId,
        name:
          first.businessUser.user.name ||
          first.businessUser.user.email ||
          'Former team member',
        commissionType: null,
        commissionValue: null,
        total: moneyByCurrency(memberRows),
        basis: moneyByCurrency(
          memberRows.map((row) => ({
            currency: row.currency,
            amount: row.basisAmount,
          })),
        ),
        lineCount: memberRows.length,
      });
    }

    return {
      from: from.toISOString(),
      to: to.toISOString(),
      staff,
      total: moneyByCurrency(rows),
    };
  }

  /**
   * One member's individual earning lines — the payslip behind the report
   * figure. Every line carries the rate that was applied to it, so "why is this
   * one 15% when I'm on 40%?" is answerable from the row itself.
   */
  async statement(
    restaurantId: string,
    businessUserId: string,
    from: Date,
    to: Date,
  ) {
    if (to.getTime() <= from.getTime()) {
      throw new BadRequestException('`to` must be after `from`');
    }

    const member = await this.prisma.businessUser.findFirst({
      where: { id: businessUserId, restaurantId },
      select: { id: true },
    });
    if (!member) throw new NotFoundException('Team member not found');

    const lines = await this.prisma.staffCommission.findMany({
      where: { restaurantId, businessUserId, earnedAt: { gte: from, lt: to } },
      include: {
        order: { select: { orderNumber: true } },
      },
      orderBy: [{ earnedAt: 'asc' }, { id: 'asc' }],
    });

    return {
      businessUserId,
      from: from.toISOString(),
      to: to.toISOString(),
      lines: lines.map((line) => ({
        id: line.id,
        orderId: line.orderId,
        orderNumber: line.order.orderNumber,
        appointmentId: line.appointmentId,
        itemName: line.itemName,
        basisAmount: Number(line.basisAmount),
        rateType: line.rateType,
        rateValue: Number(line.rateValue),
        amount: Number(line.amount),
        currency: line.currency,
        source: line.source,
        earnedAt: line.earnedAt.toISOString(),
      })),
      total: moneyByCurrency(lines),
    };
  }

  /**
   * Set or clear a member's default rate.
   *
   * Takes effect from the next order only. Rows already written keep the rate
   * they were computed with, which is the whole reason they store it — a
   * renegotiated split must not restate a pay period that has already been
   * paid out.
   */
  async setRate(
    restaurantId: string,
    actorUserId: string,
    businessUserId: string,
    dto: SetStaffCommissionDto,
  ) {
    const member = await this.prisma.businessUser.findFirst({
      where: { id: businessUserId, restaurantId, status: { not: 'removed' } },
      select: { id: true, commissionType: true, commissionValue: true },
    });
    if (!member) throw new NotFoundException('Team member not found');

    // Clearing is `type: null`, not a value of 0 — 0 would mean "on commission,
    // earning nothing", which reads identically on a report but behaves
    // differently the moment a per-service rate is added.
    const clearing = dto.commissionType == null;
    if (!clearing && dto.commissionValue == null) {
      throw new BadRequestException(
        'A commission type needs a value. Send commissionType: null to remove it.',
      );
    }
    // A flat rate of 500 is ordinary; a percentage of 500 is a typo, and the
    // money path is not where a typo should first be noticed.
    if (
      dto.commissionType === 'percentage' &&
      (dto.commissionValue ?? 0) > 100
    ) {
      throw new BadRequestException(
        'A percentage commission cannot exceed 100',
      );
    }

    const updated = await this.prisma.businessUser.update({
      where: { id: businessUserId },
      data: {
        commissionType: clearing ? null : dto.commissionType,
        commissionValue: clearing ? null : dto.commissionValue,
      },
      select: { id: true, commissionType: true, commissionValue: true },
    });

    await this.audit.create(
      restaurantId,
      actorUserId,
      'commission.rate_changed',
      'business_user',
      businessUserId,
      {
        from: {
          type: member.commissionType,
          value: member.commissionValue ? Number(member.commissionValue) : null,
        },
        to: {
          type: updated.commissionType,
          value: updated.commissionValue
            ? Number(updated.commissionValue)
            : null,
        },
      },
    );

    return {
      businessUserId: updated.id,
      commissionType: updated.commissionType,
      commissionValue:
        updated.commissionValue == null
          ? null
          : Number(updated.commissionValue),
    };
  }
}
