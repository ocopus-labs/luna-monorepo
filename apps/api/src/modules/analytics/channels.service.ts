import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AGGREGATOR_CHANNELS,
  ORDER_SOURCE_LABELS,
  aggregatorChannelLabel,
  aggregatorChannelSettings,
  aggregatorSettingsOf,
  isAggregatorChannel,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { businessFinanceContext } from 'src/lib/common/utils/finance-range.util';
import {
  CREDIT_NOTE_VALUE_SQL,
  ORDER_TOTAL_SQL,
  creditNoteWindowSql,
  invoiceWindowSql,
  resolveAnalyticsRange,
  type AnalyticsRangeQuery,
} from 'src/lib/reporting';
import { roundMoney } from 'src/lib/payments';
import type {
  AnalyticsChannelRowDto,
  AnalyticsChannelsResponseDto,
} from './dto/channels.dto';

/**
 * Sales by channel (AG-04, brief §3.6 "Analytics › Sales by channel"): each
 * delivery app on its own row (Swiggy, Zomato, Other app) beside the
 * restaurant's own sources (till, QR, online, appointments), on the one
 * definition of sales (`lib/reporting/sql.ts`): invoices dated by
 * `invoicedAt` in the business currency, refunds as credit-note value dated
 * by when they were refunded. Net sales = gross − refunds.
 *
 * Commission is an **estimate**: the owner's commission % per app (Settings
 * › Online apps) × net sales, until a settlement file is uploaded (phase
 * B2). Revenue roles only (MANAGER+, ACCOUNTANT); STAFF never see it.
 */
@Injectable()
export class AnalyticsChannelsService {
  constructor(private readonly prisma: PrismaService) {}

  async getChannels(
    businessId: string,
    query: AnalyticsRangeQuery,
  ): Promise<AnalyticsChannelsResponseDto> {
    const [{ timeZone, currency }, business] = await Promise.all([
      businessFinanceContext(this.prisma, businessId),
      this.prisma.restaurant.findUnique({
        where: { id: businessId },
        select: { settings: true },
      }),
    ]);
    const range = resolveAnalyticsRange(query, timeZone);
    const window = { start: range.start, end: range.end };
    const keySql = Prisma.sql`CASE WHEN COALESCE(o.order_source, 'pos') = 'aggregator'
      THEN 'app:' || COALESCE(o.channel, 'other')
      ELSE COALESCE(o.order_source, 'pos') END`;

    const [invoices, refunds] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{ key: string; orders: bigint | number; gross: unknown }>
      >(Prisma.sql`
        SELECT ${keySql} AS key, COUNT(*) AS orders,
               COALESCE(SUM(${ORDER_TOTAL_SQL}), 0) AS gross
        FROM orders o
        WHERE ${invoiceWindowSql(businessId, window)}
          AND o.currency = ${currency}
        GROUP BY 1`),
      this.prisma.$queryRaw<Array<{ key: string; refunds: unknown }>>(
        Prisma.sql`
        SELECT ${keySql} AS key,
               COALESCE(SUM(${CREDIT_NOTE_VALUE_SQL}), 0) AS refunds
        FROM refunds rf
        JOIN payments p ON p.id = rf.payment_id
        JOIN orders o ON o.id = p.order_id
        WHERE ${creditNoteWindowSql(businessId, window)}
          AND o.currency = ${currency}
          AND ${CREDIT_NOTE_VALUE_SQL} > 0
        GROUP BY 1`,
      ),
    ]);

    const settings = aggregatorSettingsOf(business?.settings);
    const figures = new Map<
      string,
      { orders: number; gross: number; refunds: number }
    >();
    const at = (key: string) => {
      const f = figures.get(key) ?? { orders: 0, gross: 0, refunds: 0 };
      figures.set(key, f);
      return f;
    };
    for (const r of invoices) {
      const f = at(r.key);
      f.orders += Number(r.orders) || 0;
      f.gross += Number(r.gross) || 0;
    }
    for (const r of refunds) at(r.key).refunds += Number(r.refunds) || 0;

    // Every enabled app shows, even on a quiet day, so the owner sees "0".
    for (const c of settings.channels) {
      if (c.enabled) at(`app:${c.channel}`);
    }

    const rows: AnalyticsChannelRowDto[] = [...figures.entries()].map(
      ([key, f]) => {
        const gross = roundMoney(f.gross);
        const refunded = roundMoney(f.refunds);
        const net = roundMoney(gross - refunded);
        const base = {
          orders: f.orders,
          grossSales: gross,
          refunds: refunded,
          netSales: net,
          averageOrderValue: f.orders > 0 ? roundMoney(gross / f.orders) : 0,
        };
        if (key.startsWith('app:')) {
          const raw = key.slice(4);
          const channel = isAggregatorChannel(raw) ? raw : 'other';
          const pct = aggregatorChannelSettings(
            settings,
            channel,
          ).commissionPct;
          const commission = pct == null ? null : roundMoney((net * pct) / 100);
          return {
            key: channel,
            label: aggregatorChannelLabel(channel),
            kind: 'app' as const,
            ...base,
            commissionPct: pct,
            estimatedCommission: commission,
            estimatedPayout:
              commission == null ? null : roundMoney(net - commission),
          };
        }
        return {
          key,
          label: ORDER_SOURCE_LABELS[key] ?? key,
          kind: 'in_house' as const,
          ...base,
          commissionPct: null,
          estimatedCommission: null,
          estimatedPayout: null,
        };
      },
    );
    const order = (r: AnalyticsChannelRowDto) =>
      r.kind === 'in_house'
        ? -1
        : (AGGREGATOR_CHANNELS as readonly string[]).indexOf(r.key);
    rows.sort((a, b) => order(a) - order(b) || b.netSales - a.netSales);

    const sum = (pick: (r: AnalyticsChannelRowDto) => number) =>
      roundMoney(rows.reduce((s, r) => s + pick(r), 0));
    const apps = rows.filter((r) => r.kind === 'app');
    return {
      period: { from: range.from, to: range.to, timeZone },
      currency,
      asOf: new Date().toISOString(),
      rows,
      totals: {
        orders: rows.reduce((n, r) => n + r.orders, 0),
        grossSales: sum((r) => r.grossSales),
        refunds: sum((r) => r.refunds),
        netSales: sum((r) => r.netSales),
      },
      apps: {
        orders: apps.reduce((n, r) => n + r.orders, 0),
        netSales: roundMoney(apps.reduce((s, r) => s + r.netSales, 0)),
        estimatedCommission: roundMoney(
          apps.reduce((s, r) => s + (r.estimatedCommission ?? 0), 0),
        ),
      },
      commissionIsEstimate: true,
    };
  }
}
