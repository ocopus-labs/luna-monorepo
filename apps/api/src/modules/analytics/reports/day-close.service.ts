import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { PaymentService } from 'src/modules/payment';
import { TaxService } from 'src/modules/tax';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { rolledSalesFigures } from 'src/lib/reporting';
import { AnalyticsService, rangeDto, salesDto } from '../analytics.service';
import type {
  DayCloseDrawersDto,
  DayCloseResponseDto,
  DayCloseTaxRateDto,
} from '../dto/reports.dto';
import { paymentsDto } from './reports.service';

/**
 * Who reads the day close: MANAGER and above. STAFF never see totals
 * (staff-sees-only-accessible); ACCOUNTANT has the reports summary and GST
 * pages, not the till's day close.
 */
export const DAY_CLOSE_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

const DRAWER_ROWS = 50;

const num = (v: Prisma.Decimal | null | undefined): number | null =>
  v == null ? null : new Prisma.Decimal(v).toDecimalPlaces(2).toNumber();

/**
 * CQ-21 (R-19): the printable day close ("Z report") for one business day.
 * It only gathers aggregates other pages already compute, so it agrees with
 * them to the paisa: the sales summary is the reports hub's (rollup for a
 * closed day, live for today), the tenders are Finance's payments summary,
 * the drawer lines are what each drawer stored when it was closed, and tax
 * by rate is the GST return's slab table. No new money math.
 */
@Injectable()
export class DayCloseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
    private readonly payments: PaymentService,
    private readonly tax: TaxService,
  ) {}

  async getDayClose(
    businessId: string,
    date: string | undefined,
    role: string,
    now: Date = new Date(),
  ): Promise<DayCloseResponseDto> {
    // The route's guard already refuses other roles; this keeps the rule
    // with the figures if the service is ever called from elsewhere.
    if (!(DAY_CLOSE_ROLES as readonly string[]).includes(role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'The day close is for managers and owners.',
      });
    }
    const ctx = await this.analytics.context(businessId);
    const day = date ?? formatDateOnlyInTz(now, ctx.timeZone);
    const { range } = await this.analytics.range(
      businessId,
      { from: day, to: day },
      now,
    );
    const today = formatDateOnlyInTz(now, ctx.timeZone);

    const [business, figures, pay, drawers, taxByRate] = await Promise.all([
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { name: true },
      }),
      rolledSalesFigures(this.prisma, {
        businessId,
        currency: ctx.currency,
        timeZone: ctx.timeZone,
        from: day,
        to: day,
        today,
      }),
      this.payments.getPaymentSummary(businessId, { from: day, to: day }),
      this.drawers(businessId, range),
      this.taxByRate(businessId, day),
    ]);

    return {
      asOf: now.toISOString(),
      businessName: business?.name ?? '',
      currency: ctx.currency,
      range: rangeDto(range),
      summary: {
        ...salesDto(figures),
        invoiceTax: figures.invoiceTax,
        creditNoteTax: figures.creditNoteTax,
      },
      excluded: figures.excluded,
      payments: paymentsDto(pay.summary),
      drawers,
      taxByRate,
    };
  }

  /** Drawers closed in the day's window; null when there was never one. */
  private async drawers(
    businessId: string,
    window: { start: Date; end: Date },
  ): Promise<DayCloseDrawersDto | null> {
    const where = {
      businessId,
      status: 'closed',
      closedAt: { gte: window.start, lt: window.end },
    };
    const [any, rows, totals, stillOpen] = await Promise.all([
      this.prisma.cashDrawerSession.findFirst({
        where: { businessId },
        select: { id: true },
      }),
      this.prisma.cashDrawerSession.findMany({
        where,
        orderBy: { closedAt: 'asc' },
        take: DRAWER_ROWS,
        select: {
          id: true,
          openedAt: true,
          closedAt: true,
          openingAmount: true,
          expectedAmount: true,
          actualAmount: true,
          difference: true,
          closedBy: { select: { name: true } },
        },
      }),
      this.prisma.cashDrawerSession.aggregate({
        where,
        _sum: { difference: true },
      }),
      this.prisma.cashDrawerSession.count({
        where: { businessId, status: 'open' },
      }),
    ]);
    if (!any) return null;
    return {
      sessions: rows.map((s) => ({
        id: s.id,
        openedAt: s.openedAt.toISOString(),
        closedAt: (s.closedAt ?? s.openedAt).toISOString(),
        closedBy: s.closedBy?.name?.trim() || null,
        openingAmount: num(s.openingAmount) ?? 0,
        expectedAmount: num(s.expectedAmount),
        countedAmount: num(s.actualAmount),
        difference: num(s.difference),
      })),
      difference: num(totals._sum.difference) ?? 0,
      stillOpen,
    };
  }

  /** The GST return's slabs for the day; null when GST isn't on. */
  private async taxByRate(
    businessId: string,
    day: string,
  ): Promise<DayCloseTaxRateDto[] | null> {
    const settings = await this.tax.getSettings(businessId);
    if (!settings.enabled || settings.regime !== 'gst_india') return null;
    const gst = await this.tax.getGstSummary(businessId, day, day);
    return gst.rateSummary.map((r) => ({
      rate: r.rate,
      invoiceCount: r.invoiceCount,
      taxableValue: r.taxableValue,
      cgst: r.cgst,
      sgst: r.sgst,
      igst: r.igst,
      otherTax: r.otherTax,
      totalTax: r.totalTax,
    }));
  }
}
