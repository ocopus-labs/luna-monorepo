import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { ReportQueryDto, SaveReportDto } from '../dto/report-builder.dto';

export interface ReportDimension {
  key: string;
  label: string;
  description: string;
}

export interface ReportMetric {
  key: string;
  label: string;
  description: string;
  format: 'number' | 'currency' | 'percentage';
}

export interface ReportResult {
  columns: { key: string; label: string; format?: string }[];
  rows: Record<string, unknown>[];
  totals: Record<string, number>;
  meta: {
    dimensions: string[];
    metrics: string[];
    rowCount: number;
    executedAt: string;
  };
}

const AVAILABLE_DIMENSIONS: ReportDimension[] = [
  { key: 'date', label: 'Date', description: 'Order date (day)' },
  {
    key: 'menuItem',
    label: 'Menu Item',
    description: 'Individual menu items sold',
  },
  { key: 'category', label: 'Category', description: 'Item category' },
  {
    key: 'staff',
    label: 'Staff',
    description: 'Staff member who processed the order',
  },
  {
    key: 'paymentMethod',
    label: 'Payment Method',
    description: 'Method of payment',
  },
  {
    key: 'hour',
    label: 'Hour of Day',
    description: 'Hour when order was placed (0-23)',
  },
  {
    key: 'dayOfWeek',
    label: 'Day of Week',
    description: 'Day of the week (Mon-Sun)',
  },
];

const AVAILABLE_METRICS: ReportMetric[] = [
  {
    key: 'revenue',
    label: 'Revenue',
    description: 'Total revenue from orders',
    format: 'currency',
  },
  {
    key: 'orderCount',
    label: 'Order Count',
    description: 'Number of orders',
    format: 'number',
  },
  {
    key: 'avgOrderValue',
    label: 'Avg Order Value',
    description: 'Average value per order',
    format: 'currency',
  },
  {
    key: 'itemQuantity',
    label: 'Item Quantity',
    description: 'Total items sold',
    format: 'number',
  },
  {
    key: 'discountTotal',
    label: 'Discount Total',
    description: 'Total discounts applied',
    format: 'currency',
  },
  {
    key: 'taxTotal',
    label: 'Tax Total',
    description: 'Total tax collected',
    format: 'currency',
  },
];

const VALID_DIMENSION_KEYS = new Set(AVAILABLE_DIMENSIONS.map((d) => d.key));
const VALID_METRIC_KEYS = new Set(AVAILABLE_METRICS.map((m) => m.key));

const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

@Injectable()
export class ReportBuilderService {
  private readonly logger = new Logger(ReportBuilderService.name);

  constructor(private prisma: PrismaService) {}

  getDimensions(): ReportDimension[] {
    return AVAILABLE_DIMENSIONS;
  }

  getMetrics(): ReportMetric[] {
    return AVAILABLE_METRICS;
  }

  async executeQuery(
    restaurantId: string,
    config: ReportQueryDto,
  ): Promise<ReportResult> {
    this.validateConfig(config);

    const { metrics, dimensions, filters, sortBy } = config;
    const needsItemJoin = this.needsItemJoin(dimensions, metrics);

    const { selectClauses, groupClauses } = this.buildDimensionClauses(
      dimensions,
      needsItemJoin,
    );
    const metricClauses = this.buildMetricClauses(metrics, needsItemJoin);
    const whereClauses = this.buildWhereClauses(restaurantId, filters);
    const orderClause = this.buildOrderClause(sortBy, dimensions, metrics);

    const fromClause = needsItemJoin
      ? 'orders, jsonb_array_elements(items) as item'
      : 'orders';

    const sql = `
      SELECT
        ${[...selectClauses, ...metricClauses].join(',\n        ')}
      FROM ${fromClause}
      WHERE ${whereClauses.join(' AND ')}
      GROUP BY ${groupClauses.join(', ')}
      ${orderClause}
      LIMIT 1000
    `;

    this.logger.debug(`Report query: ${sql}`);

    try {
      const rows =
        await this.prisma.$queryRawUnsafe<Record<string, unknown>[]>(sql);

      const columns = [
        ...dimensions.map((d) => {
          const dim = AVAILABLE_DIMENSIONS.find((ad) => ad.key === d);
          return { key: d, label: dim?.label || d };
        }),
        ...metrics.map((m) => {
          const met = AVAILABLE_METRICS.find((am) => am.key === m);
          return { key: m, label: met?.label || m, format: met?.format };
        }),
      ];

      const processedRows = rows.map((row) =>
        this.processRow(row, dimensions, metrics),
      );
      const totals = this.computeTotals(processedRows, metrics);

      return {
        columns,
        rows: processedRows,
        totals,
        meta: {
          dimensions,
          metrics,
          rowCount: processedRows.length,
          executedAt: new Date().toISOString(),
        },
      };
    } catch (error) {
      this.logger.error(`Report query failed: ${error}`);
      throw new BadRequestException('Failed to execute report query');
    }
  }

  async saveReport(restaurantId: string, dto: SaveReportDto, userId: string) {
    this.validateConfig(dto.config);

    return this.prisma.savedReport.create({
      data: {
        restaurantId,
        name: dto.name,
        config: dto.config as unknown as Prisma.InputJsonValue,
        isShared: dto.isShared ?? false,
        createdBy: userId,
      },
    });
  }

  async getSavedReports(restaurantId: string, userId: string) {
    return this.prisma.savedReport.findMany({
      where: {
        restaurantId,
        OR: [{ createdBy: userId }, { isShared: true }],
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async runSavedReport(
    restaurantId: string,
    reportId: string,
  ): Promise<{ report: { id: string; name: string }; result: ReportResult }> {
    const report = await this.prisma.savedReport.findFirst({
      where: { id: reportId, restaurantId },
    });

    if (!report) {
      throw new NotFoundException('Saved report not found');
    }

    const config = report.config as unknown as ReportQueryDto;
    const result = await this.executeQuery(restaurantId, config);

    return {
      report: { id: report.id, name: report.name },
      result,
    };
  }

  async deleteSavedReport(
    restaurantId: string,
    reportId: string,
    userId: string,
  ) {
    const report = await this.prisma.savedReport.findFirst({
      where: { id: reportId, restaurantId, createdBy: userId },
    });

    if (!report) {
      throw new NotFoundException('Saved report not found or not owned by you');
    }

    await this.prisma.savedReport.delete({ where: { id: reportId } });
    return { message: 'Report deleted' };
  }

  // ==================== Private helpers ====================

  private validateConfig(config: ReportQueryDto) {
    for (const d of config.dimensions) {
      if (!VALID_DIMENSION_KEYS.has(d)) {
        throw new BadRequestException(`Invalid dimension: ${d}`);
      }
    }
    for (const m of config.metrics) {
      if (!VALID_METRIC_KEYS.has(m)) {
        throw new BadRequestException(`Invalid metric: ${m}`);
      }
    }
  }

  private needsItemJoin(dimensions: string[], metrics: string[]): boolean {
    const itemDimensions = new Set(['menuItem', 'category']);
    const itemMetrics = new Set(['itemQuantity']);
    return (
      dimensions.some((d) => itemDimensions.has(d)) ||
      metrics.some((m) => itemMetrics.has(m))
    );
  }

  private buildDimensionClauses(
    dimensions: string[],
    needsItemJoin: boolean,
  ): { selectClauses: string[]; groupClauses: string[] } {
    const selectClauses: string[] = [];
    const groupClauses: string[] = [];

    for (const dim of dimensions) {
      switch (dim) {
        case 'date':
          selectClauses.push('DATE(orders.created_at)::text as date');
          groupClauses.push('DATE(orders.created_at)');
          break;
        case 'menuItem':
          selectClauses.push(
            "COALESCE(item->>'name', 'Unknown') as \"menuItem\"",
          );
          groupClauses.push("item->>'name'");
          break;
        case 'category':
          selectClauses.push(
            "COALESCE(item->>'category', 'Uncategorized') as category",
          );
          groupClauses.push("item->>'category'");
          break;
        case 'staff':
          selectClauses.push('orders.staff_name as staff');
          groupClauses.push('orders.staff_name');
          break;
        case 'paymentMethod':
          // Use a subquery-based approach via lateral join for payment method
          selectClauses.push(
            "COALESCE((SELECT p.method FROM payments p WHERE p.order_id = orders.id AND p.status = 'completed' LIMIT 1), 'unknown') as \"paymentMethod\"",
          );
          groupClauses.push(
            "COALESCE((SELECT p.method FROM payments p WHERE p.order_id = orders.id AND p.status = 'completed' LIMIT 1), 'unknown')",
          );
          break;
        case 'hour':
          selectClauses.push(
            'EXTRACT(HOUR FROM orders.created_at)::int as hour',
          );
          groupClauses.push('EXTRACT(HOUR FROM orders.created_at)');
          break;
        case 'dayOfWeek':
          selectClauses.push(
            'EXTRACT(DOW FROM orders.created_at)::int as "dayOfWeek"',
          );
          groupClauses.push('EXTRACT(DOW FROM orders.created_at)');
          break;
      }
    }

    return { selectClauses, groupClauses };
  }

  private buildMetricClauses(
    metrics: string[],
    needsItemJoin: boolean,
  ): string[] {
    const clauses: string[] = [];

    for (const metric of metrics) {
      switch (metric) {
        case 'revenue':
          if (needsItemJoin) {
            clauses.push(
              "SUM(COALESCE((item->>'totalPrice')::numeric, COALESCE((item->>'price')::numeric, 0) * COALESCE((item->>'quantity')::int, 1))) as revenue",
            );
          } else {
            clauses.push(
              "COALESCE(SUM((orders.pricing->>'total')::numeric), 0) as revenue",
            );
          }
          break;
        case 'orderCount':
          if (needsItemJoin) {
            clauses.push('COUNT(DISTINCT orders.id) as "orderCount"');
          } else {
            clauses.push('COUNT(*) as "orderCount"');
          }
          break;
        case 'avgOrderValue':
          if (needsItemJoin) {
            clauses.push(
              'CASE WHEN COUNT(DISTINCT orders.id) > 0 THEN COALESCE(SUM(DISTINCT (orders.pricing->>\'total\')::numeric), 0) / COUNT(DISTINCT orders.id) ELSE 0 END as "avgOrderValue"',
            );
          } else {
            clauses.push(
              'CASE WHEN COUNT(*) > 0 THEN COALESCE(SUM((orders.pricing->>\'total\')::numeric), 0) / COUNT(*) ELSE 0 END as "avgOrderValue"',
            );
          }
          break;
        case 'itemQuantity':
          clauses.push(
            'SUM(COALESCE((item->>\'quantity\')::int, 1)) as "itemQuantity"',
          );
          break;
        case 'discountTotal':
          if (needsItemJoin) {
            clauses.push(
              'COALESCE(SUM(DISTINCT (orders.pricing->>\'discountAmount\')::numeric), 0) as "discountTotal"',
            );
          } else {
            clauses.push(
              'COALESCE(SUM((orders.pricing->>\'discountAmount\')::numeric), 0) as "discountTotal"',
            );
          }
          break;
        case 'taxTotal':
          if (needsItemJoin) {
            clauses.push(
              'COALESCE(SUM(DISTINCT (orders.pricing->>\'taxAmount\')::numeric), 0) as "taxTotal"',
            );
          } else {
            clauses.push(
              'COALESCE(SUM((orders.pricing->>\'taxAmount\')::numeric), 0) as "taxTotal"',
            );
          }
          break;
      }
    }

    return clauses;
  }

  private buildWhereClauses(
    restaurantId: string,
    filters?: ReportQueryDto['filters'],
  ): string[] {
    const clauses: string[] = [
      `orders.restaurant_id = '${this.escapeString(restaurantId)}'`,
      "orders.status != 'cancelled'",
    ];

    if (filters) {
      if (filters.startDate) {
        clauses.push(
          `orders.created_at >= '${this.escapeString(filters.startDate)}'::timestamptz`,
        );
      }
      if (filters.endDate) {
        clauses.push(
          `orders.created_at <= '${this.escapeString(filters.endDate)}'::timestamptz`,
        );
      }
      if (filters.staffId) {
        clauses.push(
          `orders.staff_id = '${this.escapeString(filters.staffId)}'`,
        );
      }
      if (filters.category) {
        clauses.push(
          `EXISTS (SELECT 1 FROM jsonb_array_elements(orders.items) i WHERE i->>'category' = '${this.escapeString(filters.category)}')`,
        );
      }
      if (filters.orderStatus) {
        clauses.push(
          `orders.status = '${this.escapeString(filters.orderStatus)}'`,
        );
      }
    }

    return clauses;
  }

  private buildOrderClause(
    sortBy: string[] | undefined,
    dimensions: string[],
    metrics: string[],
  ): string {
    if (sortBy && sortBy.length > 0) {
      const validSort = sortBy
        .map((s) => {
          const desc = s.startsWith('-');
          const key = desc ? s.slice(1) : s;
          if ([...dimensions, ...metrics].includes(key)) {
            return `"${key}" ${desc ? 'DESC' : 'ASC'}`;
          }
          return null;
        })
        .filter(Boolean);

      if (validSort.length > 0) {
        return `ORDER BY ${validSort.join(', ')}`;
      }
    }

    // Default: order by first dimension
    if (dimensions.length > 0) {
      const firstDim = dimensions[0];
      if (firstDim === 'date') return 'ORDER BY date ASC';
      if (firstDim === 'hour') return 'ORDER BY hour ASC';
      if (firstDim === 'dayOfWeek') return 'ORDER BY "dayOfWeek" ASC';
    }

    return '';
  }

  private processRow(
    row: Record<string, unknown>,
    dimensions: string[],
    metrics: string[],
  ): Record<string, unknown> {
    const result: Record<string, unknown> = {};

    for (const dim of dimensions) {
      if (dim === 'dayOfWeek') {
        const dow = Number(row.dayOfWeek ?? 0);
        result.dayOfWeek = DAY_NAMES[dow] || `Day ${dow}`;
      } else {
        result[dim] = row[dim] ?? null;
      }
    }

    for (const metric of metrics) {
      const value = row[metric];
      result[metric] =
        value !== null && value !== undefined
          ? Math.round(Number(value) * 100) / 100
          : 0;
    }

    return result;
  }

  private computeTotals(
    rows: Record<string, unknown>[],
    metrics: string[],
  ): Record<string, number> {
    const totals: Record<string, number> = {};

    for (const metric of metrics) {
      if (metric === 'avgOrderValue') {
        const sum = rows.reduce(
          (acc, r) => acc + Number(r.revenue ?? r.avgOrderValue ?? 0),
          0,
        );
        const count = rows.reduce(
          (acc, r) => acc + Number(r.orderCount ?? 1),
          0,
        );
        totals[metric] = count > 0 ? Math.round((sum / count) * 100) / 100 : 0;
      } else {
        totals[metric] =
          Math.round(
            rows.reduce((acc, r) => acc + Number(r[metric] ?? 0), 0) * 100,
          ) / 100;
      }
    }

    return totals;
  }

  private escapeString(value: string): string {
    return value.replace(/'/g, "''").replace(/;/g, '').replace(/--/g, '');
  }
}
