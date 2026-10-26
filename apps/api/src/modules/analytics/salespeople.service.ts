import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { limitConcurrency, dbFanoutLimit } from 'src/lib/db';
import {
  commissionBySalesperson,
  money,
  salesBySalesperson,
  salesByVariant,
  type AnalyticsRangeQuery,
  type CommissionSum,
  type SalesDimensionRange,
  type SalespersonSalesRow,
} from 'src/lib/reporting';
import { AnalyticsService, rangeDto } from './analytics.service';
import type {
  SalesVariantsQueryDto,
  SalesVariantsResponseDto,
  SalespersonSalesCurrencyDto,
  SalespersonSalesResponseDto,
  SalespersonSalesRowDto,
} from './dto/salespeople.dto';

/**
 * Who may read salesperson sales and commission (RX-33): MANAGER and above
 * and ACCOUNTANT, the payroll roles. STAFF never: no money totals for STAFF
 * anywhere, and a salesperson must not read colleagues' sales or earnings.
 * The controller's `@BusinessRoles` is the gate; this is the defensive copy.
 */
export const SALESPEOPLE_ROLES: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
];

const VARIANT_ROWS_DEFAULT = 50;

const ZERO_COMMISSION = { earned: 0, reversed: 0, net: 0, lines: 0 };

/**
 * RX-33: sales and commission by salesperson, and sales by variant, on the
 * retail rollup dimensions (`src/lib/reporting/salespeople.ts`): closed days
 * from `sales_daily_items` where they carry the dimensions, the rest live,
 * one bucket per currency. Uncached: a sale shows on the next read.
 */
@Injectable()
export class SalespeopleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
  ) {}

  private assertRole(role: string): void {
    if (!SALESPEOPLE_ROLES.includes(role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Salesperson sales are for managers, owners and accountants.',
      });
    }
  }

  private async rangeFor(
    businessId: string,
    query: AnalyticsRangeQuery,
    now: Date,
  ) {
    const { ctx, range } = await this.analytics.range(businessId, query, now);
    const r: SalesDimensionRange = {
      businessId,
      timeZone: ctx.timeZone,
      from: range.from,
      to: range.to,
      today: formatDateOnlyInTz(now, ctx.timeZone),
      window: range,
    };
    return { ctx, range, r };
  }

  async getSalespeople(
    businessId: string,
    query: AnalyticsRangeQuery,
    role: string,
    now: Date = new Date(),
  ): Promise<SalespersonSalesResponseDto> {
    this.assertRole(role);
    const { ctx, range, r } = await this.rangeFor(businessId, query, now);
    const run = limitConcurrency(dbFanoutLimit());
    const [sales, commission] = await Promise.all([
      run(() => salesBySalesperson(this.prisma, r)),
      run(() => commissionBySalesperson(this.prisma, businessId, range)),
    ]);
    const names = await this.namesOf(businessId, [
      ...sales.rows.map((x) => x.staffId),
      ...commission.map((x) => x.userId),
    ]);
    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      range: rangeDto(range),
      rolledDays: sales.rolledDays,
      currencies: bucketSalespeople(
        ctx.currency,
        sales.rows,
        commission,
        names,
      ),
    };
  }

  async getVariants(
    businessId: string,
    query: SalesVariantsQueryDto,
    role: string,
    now: Date = new Date(),
  ): Promise<SalesVariantsResponseDto> {
    this.assertRole(role);
    const { staffId, item, limit, ...rangeQuery } = query;
    const { ctx, range, r } = await this.rangeFor(businessId, rangeQuery, now);
    const res = await salesByVariant(this.prisma, r, {
      ...(staffId !== undefined && {
        staffId: staffId === 'none' ? '' : staffId,
      }),
      ...(item !== undefined && { itemKey: item }),
      limit: limit
        ? parseInt(limit, 10) || VARIANT_ROWS_DEFAULT
        : VARIANT_ROWS_DEFAULT,
    });
    const groups = new Map<
      string,
      SalesVariantsResponseDto['currencies'][number]
    >();
    for (const row of res.rows) {
      const { currency, ...rest } = row;
      const g = groups.get(currency) ?? {
        currency,
        rows: [],
        count: res.totals.get(currency) ?? 0,
      };
      g.rows.push(rest);
      groups.set(currency, g);
    }
    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      range: rangeDto(range),
      rolledDays: res.rolledDays,
      currencies: sortCurrencies(ctx.currency, [...groups.values()]),
    };
  }

  /**
   * Current names for user ids that are (or were) members of this business:
   * the membership filter is the tenant check, so an id from anywhere else
   * resolves to nothing ("Removed staff").
   */
  private async namesOf(
    businessId: string,
    ids: ReadonlyArray<string | null>,
  ): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    if (!wanted.length) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: wanted }, businessUsers: { some: { businessId } } },
      select: { id: true, name: true },
    });
    return new Map(
      users
        .filter((u) => u.name?.trim())
        .map((u) => [u.id, (u.name ?? '').trim()]),
    );
  }
}

/** The business currency first, then the rest alphabetically. */
function sortCurrencies<T extends { currency: string }>(
  base: string,
  list: T[],
): T[] {
  return list.sort((a, b) =>
    a.currency === base
      ? -1
      : b.currency === base
        ? 1
        : a.currency.localeCompare(b.currency),
  );
}

/**
 * Fold sales rows and commission sums into one bucket per currency, one row
 * per salesperson (a member with commission but no sales in the range still
 * gets a row). Totals are summed as Decimals from the rounded rows, so a
 * bucket's total is exactly the sum of what it shows.
 */
export function bucketSalespeople(
  base: string,
  sales: readonly SalespersonSalesRow[],
  commission: readonly CommissionSum[],
  names: ReadonlyMap<string, string>,
): SalespersonSalesCurrencyDto[] {
  const buckets = new Map<string, Map<string, SalespersonSalesRowDto>>();
  const nameOf = (id: string | null) =>
    id === null ? 'No salesperson' : names.get(id) || 'Removed staff';
  const rowFor = (currency: string, id: string | null) => {
    const b =
      buckets.get(currency) ?? new Map<string, SalespersonSalesRowDto>();
    buckets.set(currency, b);
    const k = id ?? '';
    let row = b.get(k);
    if (!row) {
      row = {
        staffId: id,
        name: nameOf(id),
        quantity: 0,
        grossValue: 0,
        lineDiscounts: 0,
        netValue: 0,
        items: 0,
        commission: { ...ZERO_COMMISSION },
      };
      b.set(k, row);
    }
    return row;
  };
  for (const s of sales) {
    const row = rowFor(s.currency, s.staffId);
    row.quantity = s.quantity;
    row.grossValue = s.grossValue;
    row.lineDiscounts = s.lineDiscounts;
    row.netValue = s.netValue;
    row.items = s.items;
  }
  for (const c of commission) {
    const row = rowFor(c.currency, c.userId);
    row.commission = {
      earned: c.earned,
      reversed: c.reversed,
      net: c.net,
      lines: c.lines,
    };
  }
  const sum = (
    rows: SalespersonSalesRowDto[],
    pick: (r: SalespersonSalesRowDto) => number,
  ) => money(rows.reduce((t, r) => t.plus(pick(r)), new Prisma.Decimal(0)));
  const out = [...buckets.entries()].map(([currency, b]) => {
    const rows = [...b.values()].sort(
      (a, z) =>
        z.netValue - a.netValue ||
        z.commission.net - a.commission.net ||
        // "No salesperson" last among equals, then by name.
        Number(a.staffId === null) - Number(z.staffId === null) ||
        a.name.localeCompare(z.name),
    );
    return {
      currency,
      rows,
      totalQuantity: Number(
        rows.reduce((t, r) => t.plus(r.quantity), new Prisma.Decimal(0)),
      ),
      totalGrossValue: sum(rows, (r) => r.grossValue),
      totalLineDiscounts: sum(rows, (r) => r.lineDiscounts),
      totalNetValue: sum(rows, (r) => r.netValue),
      totalCommission: sum(rows, (r) => r.commission.net),
    };
  });
  return sortCurrencies(base, out);
}
