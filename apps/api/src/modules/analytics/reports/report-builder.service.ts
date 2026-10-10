import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validateSync, type ValidationError } from 'class-validator';
import { ORDER_SOURCE_LABELS } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  excludedRows,
  menuCategoryNames,
  money,
  resolveAnalyticsRange,
} from 'src/lib/reporting';
import { businessFinanceContext } from 'src/lib/common/utils/finance-range.util';
import {
  REPORT_BUILDER_MAX_ROWS,
  REPORT_DIMENSIONS,
  REPORT_METRICS,
  ReportQueryDto,
  type ReportColumnDto,
  type ReportDimensionDto,
  type ReportDimensionKey,
  type ReportMetricDto,
  type ReportMetricKey,
  type ReportResultDto,
  type ReportRowDto,
  type SaveReportDto,
  type SavedReportDto,
} from '../dto/report-builder.dto';
import { METHOD_LABELS } from '../trends.service';
import {
  ITEM_DIMENSIONS,
  ITEM_METRICS,
  rowsSql,
  totalsSql,
  type BuilderSpec,
} from './report-builder.sql';

const DIMENSIONS: Record<ReportDimensionKey, ReportDimensionDto> = {
  date: {
    key: 'date',
    label: 'Date',
    description:
      'Business day (invoice date; refunds on the day they were made)',
    family: 'time',
  },
  hour: {
    key: 'hour',
    label: 'Hour',
    description: 'Hour of the invoice on the business clock (00–23)',
    family: 'time',
  },
  dayOfWeek: {
    key: 'dayOfWeek',
    label: 'Weekday',
    description: 'Weekday of the invoice (Mon–Sun)',
    family: 'time',
  },
  staff: {
    key: 'staff',
    label: 'Staff',
    description: 'The staff member who took the order',
    family: 'order',
  },
  orderSource: {
    key: 'orderSource',
    label: 'Source',
    description: 'Where the order came from (POS, QR, online)',
    family: 'order',
  },
  paymentMethod: {
    key: 'paymentMethod',
    label: 'Payment method',
    description: 'Split bills are divided by what each payment paid',
    family: 'order',
  },
  menuItem: {
    key: 'menuItem',
    label: 'Item',
    description: 'Menu item (latest name); item figures only',
    family: 'item',
  },
  category: {
    key: 'category',
    label: 'Category',
    description: 'Menu category; item figures only',
    family: 'item',
  },
};

const METRICS: Record<ReportMetricKey, ReportMetricDto> = {
  netSales: {
    key: 'netSales',
    label: 'Net sales',
    description:
      'Bills settled minus refunds made, incl. GST and service charge',
    format: 'currency',
    additive: true,
    family: 'order',
  },
  grossSales: {
    key: 'grossSales',
    label: 'Gross sales',
    description: 'Bills settled, incl. GST and service charge',
    format: 'currency',
    additive: true,
    family: 'order',
  },
  refunds: {
    key: 'refunds',
    label: 'Refunds',
    description: 'Credit notes issued in the period',
    format: 'currency',
    additive: true,
    family: 'order',
  },
  bills: {
    key: 'bills',
    label: 'Bills',
    description: 'Invoices issued in the period',
    format: 'number',
    additive: true,
    family: 'order',
  },
  averageBill: {
    key: 'averageBill',
    label: 'Average bill',
    description: 'Gross sales ÷ bills',
    format: 'currency',
    additive: false,
    family: 'order',
  },
  discounts: {
    key: 'discounts',
    label: 'Discounts',
    description: 'Order discounts on bills in the period',
    format: 'currency',
    additive: true,
    family: 'order',
  },
  tax: {
    key: 'tax',
    label: 'Tax',
    description: 'Tax on bills minus tax on credit notes',
    format: 'currency',
    additive: true,
    family: 'order',
  },
  serviceCharge: {
    key: 'serviceCharge',
    label: 'Service charge',
    description: 'Service charge on bills in the period',
    format: 'currency',
    additive: true,
    family: 'order',
  },
  itemQuantity: {
    key: 'itemQuantity',
    label: 'Item quantity',
    description: 'Items sold (cancelled lines excluded)',
    format: 'number',
    additive: true,
    family: 'item',
  },
  itemSales: {
    key: 'itemSales',
    label: 'Item sales',
    description: 'Line totals, before order discounts and refunds, excl. tax',
    format: 'currency',
    additive: true,
    family: 'item',
  },
};

/** Legacy saved-report keys (pre-BE-ANA-08) mapped onto §3 metrics. */
const LEGACY_METRICS: Record<string, ReportMetricKey> = {
  revenue: 'grossSales',
  orderCount: 'bills',
  avgOrderValue: 'averageBill',
  discountTotal: 'discounts',
  taxTotal: 'tax',
};

const WEEKDAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const METHOD_NAMES = new Map<string, string>([
  ...METHOD_LABELS.map(([k, l]) => [k, l] as [string, string]),
  ['none', 'No payment (zero bill)'],
]);

interface AggRow {
  d0: string;
  d1: string;
  item_name: string | null;
  bills: number | null;
  gross: string | null;
  cv: string | null;
  tax: string | null;
  cn_tax: string | null;
  discount: string | null;
  service_charge: string | null;
  quantity: string | null;
  item_value: string | null;
  total_rows?: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

const invalid = (message: string): never => {
  throw new BadRequestException({ code: 'REPORT_QUERY_INVALID', message });
};

function firstMessage(errors: ValidationError[]): string {
  for (const e of errors) {
    const c = e.constraints ? Object.values(e.constraints)[0] : undefined;
    if (c) return c;
    const nested = e.children?.length ? firstMessage(e.children) : '';
    if (nested) return nested;
  }
  return 'The report query is not valid.';
}

/**
 * The report builder (analytics-brief §6.4, BE-ANA-08, -21, -23): dimensions
 * and metrics from a whitelist, filters as bound values, SQL from
 * `Prisma.sql` fragments only. The range is business-timezone keys through
 * `parseFinanceRange` (≤ 366 days, the `to` day included whole). Results are
 * capped at 1,000 rows; totals come from a separate aggregate over every
 * row, with `meta.truncated` / `meta.totalRows`.
 *
 * Saved reports: a run is allowed for the creator or when shared (BE-ANA-21);
 * delete is the creator's. Reads are not audited (volume, BE-ANA-23); the
 * builder's CSV export is.
 */
@Injectable()
export class ReportBuilderService {
  private readonly logger = new Logger(ReportBuilderService.name);

  constructor(private readonly prisma: PrismaService) {}

  getDimensions(): ReportDimensionDto[] {
    return REPORT_DIMENSIONS.map((k) => DIMENSIONS[k]);
  }

  getMetrics(): ReportMetricDto[] {
    return REPORT_METRICS.map((k) => METRICS[k]);
  }

  /** Validate (again: saved configs are not request bodies) and normalise. */
  normalise(raw: unknown): ReportQueryDto {
    const src = (raw && typeof raw === 'object' ? raw : {}) as Record<
      string,
      unknown
    >;
    const filters = (
      src.filters && typeof src.filters === 'object' ? src.filters : {}
    ) as Record<string, unknown>;
    const keyOf = (v: unknown) =>
      typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)
        ? v.slice(0, 10)
        : undefined;
    const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
    const plain = {
      dimensions: list(src.dimensions),
      metrics: list(src.metrics).map((m) =>
        typeof m === 'string' ? (LEGACY_METRICS[m] ?? m) : m,
      ),
      sortBy: Array.isArray(src.sortBy)
        ? list(src.sortBy).map((s) =>
            typeof s === 'string'
              ? s.replace(
                  /^(-?)(\w+)$/,
                  (_, sign: string, k: string) =>
                    `${sign}${LEGACY_METRICS[k] ?? k}`,
                )
              : s,
          )
        : undefined,
      filters: {
        from: (filters.from as string | undefined) ?? keyOf(filters.startDate),
        to: (filters.to as string | undefined) ?? keyOf(filters.endDate),
        staffId: filters.staffId,
        category: filters.category,
        paymentMethod: filters.paymentMethod,
        orderSource: filters.orderSource,
        orderStatus: filters.orderStatus,
      },
    };
    for (const k of Object.keys(plain.filters)) {
      const f = plain.filters as Record<string, unknown>;
      if (f[k] === undefined || f[k] === null || f[k] === '') delete f[k];
    }
    const dto = plainToInstance(ReportQueryDto, plain);
    const errors = validateSync(dto, {
      whitelist: true,
      forbidNonWhitelisted: false,
    });
    if (errors.length) invalid(firstMessage(errors));
    const dims = dto.dimensions as ReportDimensionKey[];
    const mets = dto.metrics as ReportMetricKey[];
    const itemDim = dims.some((d) => ITEM_DIMENSIONS.has(d));
    if (itemDim && mets.some((m) => !ITEM_METRICS.has(m))) {
      invalid(
        'Item and category rows take item figures only (Item quantity, Item sales).',
      );
    }
    const split =
      dims.includes('paymentMethod') || !!dto.filters?.paymentMethod;
    if (split && mets.some((m) => ITEM_METRICS.has(m))) {
      invalid('Item figures cannot be split by payment method.');
    }
    for (const s of dto.sortBy ?? []) {
      const k = s.replace(/^-/, '');
      if (
        !dims.includes(k as ReportDimensionKey) &&
        !mets.includes(k as ReportMetricKey)
      ) {
        invalid(`sortBy "${k}" is not a dimension or metric of this report.`);
      }
    }
    return dto;
  }

  async executeQuery(
    restaurantId: string,
    raw: unknown,
    now: Date = new Date(),
  ): Promise<ReportResultDto> {
    const config = this.normalise(raw);
    const { timeZone, currency } = await businessFinanceContext(
      this.prisma,
      restaurantId,
    );
    const range = resolveAnalyticsRange(
      { from: config.filters?.from, to: config.filters?.to },
      timeZone,
      now,
    );
    const dims = config.dimensions as ReportDimensionKey[];
    const mets = config.metrics as ReportMetricKey[];
    const spec: BuilderSpec = {
      restaurantId,
      currency,
      timeZone,
      window: range,
      dimensions: dims,
      metrics: mets,
      filters: {
        staffId: config.filters?.staffId,
        category: config.filters?.category,
        paymentMethod: config.filters?.paymentMethod,
        orderSource: config.filters?.orderSource,
        orderStatus: config.filters?.orderStatus,
      },
      sort: (config.sortBy ?? []).map(
        (s) => [s.replace(/^-/, ''), s.startsWith('-')] as [string, boolean],
      ),
      limit: REPORT_BUILDER_MAX_ROWS,
    };

    const [rows, totalsRows, excluded] = await Promise.all([
      this.prisma.$queryRaw<AggRow[]>(rowsSql(spec)),
      this.prisma.$queryRaw<AggRow[]>(totalsSql(spec)),
      excludedRows(this.prisma, {
        scope: restaurantId,
        currency,
        window: range,
      }),
    ]);
    const labels = await this.labeller(restaurantId, dims, rows);
    const totalRows = Number(rows[0]?.total_rows ?? 0);
    // A split bill counts once per method it was paid by; the total counts
    // it once, so Bills isn't additive under a payment-method split.
    const split = dims.includes('paymentMethod');

    const columns: ReportColumnDto[] = [
      ...dims.map((d) => ({
        key: d,
        label: DIMENSIONS[d].label,
        kind: 'dimension' as const,
        format: 'text' as const,
        additive: false,
      })),
      ...mets.map((m) => ({
        key: m,
        label: METRICS[m].label,
        kind: 'metric' as const,
        format: METRICS[m].format,
        additive: METRICS[m].additive && !(m === 'bills' && split),
      })),
    ];

    const out: ReportRowDto[] = rows.map((r) => {
      const keys = dims.map((_, i) => (i === 0 ? r.d0 : r.d1) ?? '');
      return {
        keys,
        labels: dims.map((d, i) => labels(d, keys[i], r)),
        metrics: this.metricValues(mets, r),
      };
    });

    return {
      columns,
      rows: out,
      totals: this.metricValues(mets, totalsRows[0]),
      meta: {
        dimensions: dims,
        metrics: mets,
        from: range.from,
        to: range.to,
        timeZone,
        currency,
        rowCount: out.length,
        totalRows,
        truncated: totalRows > out.length,
        limit: REPORT_BUILDER_MAX_ROWS,
        executedAt: now.toISOString(),
        excluded,
      },
    };
  }

  private metricValues(
    mets: ReportMetricKey[],
    r: AggRow | undefined,
  ): Record<string, number | null> {
    const D = (v: string | number | null | undefined) =>
      new Prisma.Decimal(v === null || v === undefined ? 0 : String(v));
    const bills = Number(r?.bills ?? 0);
    const out: Record<string, number | null> = {};
    for (const m of mets) {
      switch (m) {
        case 'netSales':
          out[m] = money(D(r?.gross).minus(D(r?.cv)));
          break;
        case 'grossSales':
          out[m] = money(r?.gross);
          break;
        case 'refunds':
          out[m] = money(r?.cv);
          break;
        case 'bills':
          out[m] = bills;
          break;
        case 'averageBill':
          out[m] = bills > 0 ? money(D(r?.gross).dividedBy(bills)) : null;
          break;
        case 'discounts':
          out[m] = money(r?.discount);
          break;
        case 'tax':
          out[m] = money(D(r?.tax).minus(D(r?.cn_tax)));
          break;
        case 'serviceCharge':
          out[m] = money(r?.service_charge);
          break;
        case 'itemQuantity':
          out[m] = Number(D(r?.quantity).toDecimalPlaces(3));
          break;
        case 'itemSales':
          out[m] = money(r?.item_value);
          break;
      }
    }
    return out;
  }

  /** Labels for dimension keys: names from current records, never free text. */
  private async labeller(
    restaurantId: string,
    dims: ReportDimensionKey[],
    rows: AggRow[],
  ): Promise<(d: ReportDimensionKey, key: string, r: AggRow) => string> {
    const staffIdx = dims.indexOf('staff');
    const staffIds =
      staffIdx >= 0
        ? [
            ...new Set(
              rows
                .map((r) => (staffIdx === 0 ? r.d0 : r.d1))
                .filter((k): k is string => !!k),
            ),
          ]
        : [];
    const [users, categories] = await Promise.all([
      staffIds.length
        ? this.prisma.user.findMany({
            where: {
              id: { in: staffIds },
              businessUsers: { some: { restaurantId } },
            },
            select: { id: true, name: true },
          })
        : Promise.resolve([] as Array<{ id: string; name: string | null }>),
      dims.includes('category')
        ? menuCategoryNames(this.prisma, restaurantId)
        : Promise.resolve(new Map<string, string>()),
    ]);
    const names = new Map(users.map((u) => [u.id, u.name?.trim() ?? '']));
    return (d, key, r) => {
      switch (d) {
        case 'date':
          return key;
        case 'hour':
          return key ? `${key}:00` : '';
        case 'dayOfWeek':
          return WEEKDAYS[Number(key)] ?? key;
        case 'staff':
          return key ? names.get(key) || 'Removed staff' : 'No staff';
        case 'orderSource':
          return ORDER_SOURCE_LABELS[key] ?? key;
        case 'paymentMethod':
          return METHOD_NAMES.get(key) ?? key;
        case 'menuItem':
          return r.item_name?.trim() || 'Unnamed item';
        case 'category':
          return key
            ? categories.get(key) || 'Removed category'
            : 'Uncategorised';
      }
    };
  }

  // ── Saved reports ────────────────────────────────────────────────────

  async saveReport(
    restaurantId: string,
    dto: SaveReportDto,
    userId: string,
  ): Promise<SavedReportDto> {
    const config = this.normalise(dto.config);
    const row = await this.prisma.savedReport.create({
      data: {
        restaurantId,
        name: dto.name.trim(),
        config: config as unknown as Prisma.InputJsonValue,
        isShared: dto.isShared ?? false,
        createdBy: userId,
      },
    });
    return (await this.present(restaurantId, [row], userId))[0];
  }

  async getSavedReports(
    restaurantId: string,
    userId: string,
  ): Promise<SavedReportDto[]> {
    const rows = await this.prisma.savedReport.findMany({
      where: {
        restaurantId,
        OR: [{ createdBy: userId }, { isShared: true }],
      },
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
    return this.present(restaurantId, rows, userId);
  }

  /** BE-ANA-21: the caller's own report, or a shared one; never a colleague's private one. */
  async runSavedReport(
    restaurantId: string,
    reportId: string,
    userId: string,
  ): Promise<{ report: SavedReportDto; result: ReportResultDto }> {
    const report = await this.prisma.savedReport.findFirst({
      where: {
        id: reportId,
        restaurantId,
        OR: [{ createdBy: userId }, { isShared: true }],
      },
    });
    if (!report) {
      throw new NotFoundException({
        code: 'REPORT_NOT_FOUND',
        message: 'Saved report not found.',
      });
    }
    const result = await this.executeQuery(restaurantId, report.config);
    const [presented] = await this.present(restaurantId, [report], userId);
    return { report: presented, result };
  }

  async deleteSavedReport(
    restaurantId: string,
    reportId: string,
    userId: string,
  ): Promise<{ message: string }> {
    const deleted = await this.prisma.savedReport.deleteMany({
      where: { id: reportId, restaurantId, createdBy: userId },
    });
    if (deleted.count !== 1) {
      throw new NotFoundException({
        code: 'REPORT_NOT_FOUND',
        message: 'Saved report not found, or it is not yours to delete.',
      });
    }
    return { message: 'Report deleted' };
  }

  private async present(
    restaurantId: string,
    rows: Array<{
      id: string;
      name: string;
      isShared: boolean;
      createdBy: string;
      createdAt: Date;
      config: Prisma.JsonValue;
    }>,
    userId: string,
  ): Promise<SavedReportDto[]> {
    const ids = [...new Set(rows.map((r) => r.createdBy))];
    const users = ids.length
      ? await this.prisma.user.findMany({
          where: { id: { in: ids }, businessUsers: { some: { restaurantId } } },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(users.map((u) => [u.id, u.name?.trim() ?? '']));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      isShared: r.isShared,
      createdBy: r.createdBy,
      creatorName: names.get(r.createdBy) || 'Removed staff',
      mine: r.createdBy === userId,
      createdAt: r.createdAt.toISOString(),
      // Normalised (legacy metric keys mapped onto §3), so the builder opens
      // an old saved report with its figures; {} when it no longer validates.
      config: this.presentConfig(r.config),
    }));
  }

  private presentConfig(raw: Prisma.JsonValue): Record<string, unknown> {
    try {
      return { ...this.normalise(raw) };
    } catch {
      return isRecord(raw) ? raw : {};
    }
  }

  /** The shown result as CSV rows (an17 Export): truncation stated first. */
  toCsv(result: ReportResultDto): {
    preamble: string | null;
    headers: string[];
    rows: (string | number)[][];
  } {
    const m = result.meta;
    const dimCols = result.columns.filter((c) => c.kind === 'dimension');
    const metCols = result.columns.filter((c) => c.kind === 'metric');
    const fmt = (c: ReportColumnDto, v: number | null | undefined) =>
      v === null || v === undefined
        ? ''
        : c.format === 'currency'
          ? v.toFixed(2)
          : v;
    const rows: (string | number)[][] = result.rows.map((r) => [
      ...r.labels,
      ...metCols.map((c) => fmt(c, r.metrics[c.key])),
    ]);
    rows.push([
      'TOTAL',
      ...dimCols.slice(1).map(() => ''),
      ...metCols.map((c) => (c.additive ? fmt(c, result.totals[c.key]) : '')),
    ]);
    return {
      preamble: m.truncated
        ? `Showing ${m.rowCount} of ${m.totalRows} rows; totals cover all rows`
        : null,
      headers: [
        ...dimCols.map((c) => c.label),
        ...metCols.map((c) =>
          c.format === 'currency' ? `${c.label} (${m.currency})` : c.label,
        ),
      ],
      rows,
    };
  }

  /** For the logger only: never the filter values. */
  describe(config: ReportQueryDto): string {
    return `${config.dimensions.join('+')} × ${config.metrics.join('+')}`;
  }
}
