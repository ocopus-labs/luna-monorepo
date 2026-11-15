import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ORDER_SOURCE_LABELS, USER_ROLES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { PaymentService } from 'src/modules/payment';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import {
  categorySales,
  invoiceAdjustments,
  itemSales,
  money,
  rolledSalesByDay,
  rolledSalesBySource,
  rolledSalesFigures,
  rollupPlan,
  type AnalyticsRangeQuery,
  type ItemQuery,
} from 'src/lib/reporting';
import { AnalyticsService, rangeDto, salesDto } from '../analytics.service';
import { METHOD_LABELS } from '../trends.service';
import type {
  ReportHubResponseDto,
  ReportPaymentsDto,
} from '../dto/reports.dto';

/** The payments summary's figures as the 8 labelled buckets (Finance's). */
export function paymentsDto(summary: {
  byMethod: unknown;
  netAmount: number;
  grossAmount: number;
  refundedAmount: number;
}): ReportPaymentsDto {
  const byMethod = (summary.byMethod ?? {}) as Record<
    string,
    { count: number; gross: number; refunds: number; net: number } | undefined
  >;
  return {
    methods: METHOD_LABELS.map(([key, label]) => ({
      key,
      label,
      count: byMethod[key]?.count ?? 0,
      gross: byMethod[key]?.gross ?? 0,
      refunds: byMethod[key]?.refunds ?? 0,
      net: byMethod[key]?.net ?? 0,
    })),
    netAmount: summary.netAmount,
    grossAmount: summary.grossAmount,
    refundedAmount: summary.refundedAmount,
  };
}

/** Who reads the full hub (MANAGER and above). */
const FULL_ROLES: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

/** Who reads the summary (D9: ACCOUNTANT too). */
const SUMMARY_ROLES: readonly string[] = [...FULL_ROLES, USER_ROLES.ACCOUNTANT];

/** Rows listed in the items and categories tables. */
const ITEM_ROWS = 100;
const CATEGORY_ROWS = 50;

/**
 * The reports hub (analytics-brief §6.3 an13/an16, §7.2 `analytics/report`,
 * §9). Summary in the GST order with a server reconciliation line, daily
 * rows, items, categories, sources, the 8 payment-method buckets (Finance's
 * cash-basis summary, labelled "Money taken") and staff.
 *
 * Closed days are read from the `sales_daily` rollup where it is safe and
 * everything else live (D8); the figures are identical either way. Roles:
 * MANAGER+ get every section; ACCOUNTANT the summary and reconciliation
 * only, with no request made for the rest (D9).
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
    private readonly payments: PaymentService,
  ) {}

  async getReport(
    businessId: string,
    query: AnalyticsRangeQuery,
    role: string,
    now: Date = new Date(),
  ): Promise<ReportHubResponseDto> {
    if (!SUMMARY_ROLES.includes(role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Reports are for managers, owners and accountants.',
      });
    }
    const full = FULL_ROLES.includes(role);
    const { ctx, range } = await this.analytics.range(businessId, query, now);
    const today = formatDateOnlyInTz(now, ctx.timeZone);
    const rq = {
      businessId,
      currency: ctx.currency,
      timeZone: ctx.timeZone,
      from: range.from,
      to: range.to,
      today,
    };
    const plan = await rollupPlan(this.prisma, rq);
    const items: ItemQuery = plan.rolled.length
      ? {
          businessId,
          currency: ctx.currency,
          liveWindows: plan.live,
          rolled: plan.rolled,
        }
      : { businessId, currency: ctx.currency, window: range };

    const [figures, itemTotals, daily, cats, bySource, pay, staff, adj] =
      await Promise.all([
        rolledSalesFigures(this.prisma, rq, plan),
        // The reconciliation needs Σ item sales over every item.
        itemSales(this.prisma, { ...items, limit: full ? ITEM_ROWS : 1 }),
        full ? rolledSalesByDay(this.prisma, rq, plan) : null,
        full
          ? categorySales(this.prisma, { ...items, limit: CATEGORY_ROWS })
          : null,
        full ? rolledSalesBySource(this.prisma, rq, plan) : null,
        full
          ? this.payments.getPaymentSummary(businessId, {
              from: range.from,
              to: range.to,
            })
          : null,
        full ? this.analytics.staffRows(businessId, ctx.currency, range) : null,
        // QA-F3 DSH-5: the bridge's other labelled parts (same invoices).
        invoiceAdjustments(this.prisma, {
          scope: businessId,
          currency: ctx.currency,
          window: range,
        }),
      ]);

    const D = (n: number) => new Prisma.Decimal(n);
    const taxAdded = money(D(figures.invoiceTax).minus(adj.taxIncluded));
    const explained = D(itemTotals.totalValue)
      .minus(adj.lineDiscounts)
      .minus(figures.discounts)
      .minus(adj.pointsDiscount)
      .plus(figures.serviceCharge)
      .plus(taxAdded)
      .plus(adj.deliveryFees)
      .minus(figures.refunds);

    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      range: rangeDto(range),
      view: full ? 'full' : 'summary',
      summary: {
        ...salesDto(figures),
        invoiceTax: figures.invoiceTax,
        creditNoteTax: figures.creditNoteTax,
      },
      excluded: figures.excluded,
      reconciliation: {
        itemSales: itemTotals.totalValue,
        lineDiscounts: adj.lineDiscounts,
        discounts: figures.discounts,
        pointsDiscount: adj.pointsDiscount,
        serviceCharge: figures.serviceCharge,
        tax: figures.invoiceTax,
        taxIncluded: adj.taxIncluded,
        taxAdded,
        deliveryFees: adj.deliveryFees,
        refunds: figures.refunds,
        other: money(D(figures.netSales).minus(explained)),
        netSales: figures.netSales,
      },
      source: {
        rolledDays: plan.rolled.length,
        liveDays: plan.live.reduce(
          (n, w) =>
            n +
            Math.round(
              (Date.parse(`${w.to}T00:00:00Z`) -
                Date.parse(`${w.from}T00:00:00Z`)) /
                86_400_000,
            ) +
            1,
          0,
        ),
      },
      daily,
      items: full
        ? itemTotals.items.map((i) => ({
            key: i.key,
            name: i.name,
            image: i.image,
            categoryId: i.categoryId,
            quantity: i.quantity,
            value: i.value,
          }))
        : null,
      itemsTotal: full
        ? {
            quantity: itemTotals.totalQuantity,
            value: itemTotals.totalValue,
            count: itemTotals.count,
          }
        : null,
      categories: cats?.categories ?? null,
      categoriesTotal: cats
        ? {
            quantity: cats.totalQuantity,
            value: cats.totalValue,
            count: cats.count,
          }
        : null,
      sources: bySource
        ? [...bySource.entries()]
            .map(([key, f]) => ({
              key,
              label: ORDER_SOURCE_LABELS[key] ?? key,
              bills: f.bills,
              grossSales: f.grossSales,
              refunds: f.refunds,
              netSales: f.netSales,
            }))
            .sort(
              (a, b) => b.netSales - a.netSales || a.key.localeCompare(b.key),
            )
        : null,
      payments: pay ? paymentsDto(pay.summary) : null,
      staff,
    };
  }

  /**
   * The report as CSV (analytics-brief §11): the first line names the period
   * and timezone; then `Section,Metric,Value,Currency` rows from the same
   * payload, money as plain numbers, negatives numeric. Never built from
   * the browser's state.
   */
  toCsv(r: ReportHubResponseDto): {
    headers: string[];
    rows: (string | number)[][];
    preamble: string;
  } {
    const c = r.currency;
    const rows: (string | number)[][] = [];
    const s = r.summary;
    const add = (
      section: string,
      metric: string,
      value: number,
      money = true,
    ) =>
      rows.push([
        section,
        metric,
        money ? value.toFixed(2) : value,
        money ? c : '',
      ]);
    add('Summary', 'Gross sales', s.grossSales);
    add('Summary', 'Refunds', s.refunds);
    add('Summary', 'Net sales (incl. tax)', s.netSales);
    add('Summary', 'Of which tax', s.tax);
    add('Summary', 'Taxable value', s.taxableValue);
    add('Summary', 'Discounts', s.discounts);
    add('Summary', 'Service charge', s.serviceCharge);
    add('Summary', 'Bills', s.bills, false);
    if (s.averageBill !== null) add('Summary', 'Average bill', s.averageBill);
    if (r.excluded.count > 0) {
      rows.push([
        'Summary',
        `Not included (${r.excluded.currencies.join(' ')})`,
        r.excluded.count,
        '',
      ]);
    }
    const rec = r.reconciliation;
    // QA-F3 DSH-5: the same labelled parts as the hub; the signed amounts
    // sum to net sales. Tax inside MRP prices is a note, not a step.
    add('Reconciliation', 'Item sales', rec.itemSales);
    if (rec.lineDiscounts !== 0)
      add('Reconciliation', 'Line discounts and offers', -rec.lineDiscounts);
    add('Reconciliation', 'Bill discounts', -rec.discounts);
    if (rec.pointsDiscount !== 0)
      add('Reconciliation', 'Loyalty points used', -rec.pointsDiscount);
    add('Reconciliation', 'Service charge', rec.serviceCharge);
    add('Reconciliation', 'Tax added on top of prices', rec.taxAdded);
    if (rec.deliveryFees !== 0)
      add('Reconciliation', 'Delivery fees', rec.deliveryFees);
    add('Reconciliation', 'Refunds', -rec.refunds);
    if (rec.other !== 0) add('Reconciliation', 'Rounding', rec.other);
    add('Reconciliation', 'Net sales', rec.netSales);
    if (rec.taxIncluded !== 0)
      add('Reconciliation note', 'Tax already inside prices', rec.taxIncluded);
    for (const d of r.daily ?? []) {
      add(`Daily ${d.date}`, 'Bills', d.bills, false);
      add(`Daily ${d.date}`, 'Gross sales', d.grossSales);
      add(`Daily ${d.date}`, 'Refunds', d.refunds);
      add(`Daily ${d.date}`, 'Net sales', d.netSales);
    }
    for (const i of r.items ?? []) {
      add('Items', `${i.name} quantity`, i.quantity, false);
      add('Items', `${i.name} sales`, i.value);
    }
    for (const k of r.categories ?? []) {
      add('Categories', `${k.name} quantity`, k.quantity, false);
      add('Categories', `${k.name} sales`, k.value);
    }
    for (const src of r.sources ?? []) {
      add('Sources', `${src.label} net sales`, src.netSales);
    }
    for (const m of r.payments?.methods ?? []) {
      add('Money taken', `${m.label} net`, m.net);
    }
    if (r.payments) add('Money taken', 'Total net', r.payments.netAmount);
    for (const st of r.staff ?? []) {
      add('Staff', `${st.name} bills`, st.bills, false);
      add('Staff', `${st.name} net sales`, st.netSales);
    }
    return {
      preamble: `Sales report,${r.range.from} to ${r.range.to},${r.range.timeZone}`,
      headers: ['Section', 'Metric', 'Value', 'Currency'],
      rows,
    };
  }
}
