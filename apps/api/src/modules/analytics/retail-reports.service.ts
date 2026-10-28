import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { limitConcurrency, dbFanoutLimit } from 'src/lib/db';
import {
  abcClassify,
  ageBucketKeys,
  annualise,
  daysBetween,
  fifoAgeing,
  gmroi,
  money,
  parseAbc,
  parseAgeEdges,
  receiptLayers,
  retailOptions,
  salesByStyleVariant,
  sellThrough,
  sizeCurve,
  stockBooksFigures,
  stockFacts,
  variantAxisValues,
  type AbcClass,
  type RetailSalesRow,
  type SalesDimensionRange,
  type StockFact,
} from 'src/lib/reporting';
import { AnalyticsService, rangeDto } from './analytics.service';
import type {
  RetailAbcCurrencyDto,
  RetailAbcResponseDto,
  RetailAgeingResponseDto,
  RetailAgeingRowDto,
  RetailGmroiResponseDto,
  RetailGmroiRowDto,
  RetailGrouping,
  RetailOptionsResponseDto,
  RetailReport,
  RetailReportQueryDto,
  RetailRowKeyDto,
  RetailSellThroughResponseDto,
  RetailSellThroughRowDto,
  RetailSizeCurveResponseDto,
  RetailValuationResponseDto,
  RetailValuationRowDto,
} from './dto/retail-reports.dto';

type Dec = Prisma.Decimal;
const ZERO = (): Dec => new Prisma.Decimal(0);
const num = (d: Dec): number => d.toNumber();
const m = (d: Dec): number => money(d);

/**
 * Who may read the retail reports (RX-46): MANAGER and above and ACCOUNTANT
 * (the roles that see revenue and stock cost). STAFF never: no money totals
 * for STAFF anywhere. The controller's `@BusinessRoles` is the gate; this is
 * the defensive copy.
 */
export const RETAIL_REPORT_ROLES: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
];

/** Rows shown on screen per report; the CSV export has them all. */
export const RETAIL_ROW_CAP = 500;

export interface RetailCsv {
  headers: string[];
  rows: (string | number)[][];
  preamble: string;
  from: string | null;
  to: string | null;
}

/**
 * RX-46 retail reports for one outlet (Reports › Retail): size curve,
 * sell-through by style/category (season = a collection filter + the date
 * range), stock ageing from FIFO receipt layers, ABC by revenue or margin,
 * stock valuation at WAC with a books parity check, and GMROI.
 *
 * Stock figures come from the stock ledger and today's WAC (business
 * currency); revenue from the one definition of item sales, one bucket per
 * currency. Each report is a fixed number of statements (no per-row reads),
 * run through `limitConcurrency`. Uncached.
 */
@Injectable()
export class RetailReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
  ) {}

  private assertRole(role: string): void {
    if (!RETAIL_REPORT_ROLES.includes(role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Retail reports are for managers, owners and accountants.',
      });
    }
  }

  private async rangeFor(
    businessId: string,
    query: RetailReportQueryDto,
    now: Date,
  ) {
    const { ctx, range } = await this.analytics.range(
      businessId,
      { from: query.from, to: query.to, period: query.period },
      now,
    );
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

  async options(
    businessId: string,
    role: string,
    axis = 'size',
  ): Promise<RetailOptionsResponseDto> {
    this.assertRole(role);
    return retailOptions(this.prisma, businessId, axis);
  }

  // ── Valuation ─────────────────────────────────────────────────────────

  async valuation(
    businessId: string,
    query: RetailReportQueryDto,
    role: string,
    now: Date = new Date(),
    cap = RETAIL_ROW_CAP,
  ): Promise<RetailValuationResponseDto> {
    this.assertRole(role);
    const { ctx, r } = await this.rangeFor(businessId, {}, now);
    const by = query.by ?? 'category';
    const run = limitConcurrency(dbFanoutLimit());
    const [facts, books] = await Promise.all([
      stockFacts(this.prisma, {
        run,
        businessId,
        categoryId: query.category,
        collectionId: query.collection,
      }),
      run(() =>
        stockBooksFigures(this.prisma, businessId, ctx.currency, r.today),
      ),
    ]);
    const rows = foldValuation(facts, by);
    const totalValue = facts.reduce((t, f) => t.plus(f.value), ZERO());
    const complete = !query.category && !query.collection;
    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      by,
      rows: rows.slice(0, cap),
      count: rows.length,
      totalItems: facts.length,
      totalOnHand: num(facts.reduce((t, f) => t.plus(f.onHand), ZERO())),
      totalValue: m(totalValue),
      parity: {
        valuation: m(totalValue),
        stockLedger: m(books.stockLedger),
        books: books.books === null ? null : m(books.books),
        ledgerDifference: m(totalValue.minus(books.stockLedger)),
        offLedgerItems: books.offLedgerItems,
        offLedgerDifference: m(books.offLedgerDifference),
        roundingDifference: m(
          totalValue.minus(books.stockLedger).minus(books.offLedgerDifference),
        ),
        booksDifference:
          books.books === null ? null : m(books.stockLedger.minus(books.books)),
        pendingDocuments: books.pendingDocuments,
        complete,
      },
    };
  }

  // ── Ageing ────────────────────────────────────────────────────────────

  async ageing(
    businessId: string,
    query: RetailReportQueryDto,
    role: string,
    now: Date = new Date(),
    cap = RETAIL_ROW_CAP,
  ): Promise<RetailAgeingResponseDto> {
    this.assertRole(role);
    const edges = parseAgeEdges(query.edges);
    if (!edges) {
      throw new BadRequestException({
        code: 'REPORT_QUERY_INVALID',
        message: 'Age buckets must be ascending whole days, like 30,60,90.',
      });
    }
    const { ctx, r } = await this.rangeFor(businessId, {}, now);
    const by = query.by ?? 'category';
    const run = limitConcurrency(dbFanoutLimit());
    const [facts, layers] = await Promise.all([
      stockFacts(this.prisma, {
        run,
        businessId,
        categoryId: query.category,
        collectionId: query.collection,
      }),
      run(() => receiptLayers(this.prisma, businessId, ctx.timeZone)),
    ]);
    const layerOf = new Map(layers.map((l) => [l.inventoryItemId, l.layers]));
    const n = edges.length + 1;
    const groups = new Map<string, AgeAcc>();
    const total = newAge(
      { key: 'total', name: '', code: null, linked: true },
      n,
    );
    for (const f of facts) {
      if (!f.onHand.greaterThan(0)) continue;
      const a = fifoAgeing(
        {
          onHand: f.onHand,
          avgCost: f.avgCost,
          receiptsNewestFirst: layerOf.get(f.id) ?? [],
        },
        r.today,
        edges,
      );
      const k = rowKey(f, by);
      const g = groups.get(k.key) ?? newAge(k, n);
      groups.set(k.key, g);
      for (const acc of [g, total]) addAge(acc, f, a);
    }
    const rows = [...groups.values()]
      .sort((x, y) => y.value.comparedTo(x.value) || cmpName(x.k, y.k))
      .map(ageDto);
    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      by,
      buckets: ageBucketKeys(edges),
      edges,
      rows: rows.slice(0, cap),
      total: ageDto(total),
    };
  }

  // ── Sell-through ──────────────────────────────────────────────────────

  async sellThrough(
    businessId: string,
    query: RetailReportQueryDto,
    role: string,
    now: Date = new Date(),
    cap = RETAIL_ROW_CAP,
  ): Promise<RetailSellThroughResponseDto> {
    this.assertRole(role);
    const { ctx, range } = await this.rangeFor(businessId, query, now);
    const by = query.by ?? 'style';
    const facts = await stockFacts(this.prisma, {
      businessId,
      linkedOnly: true,
      categoryId: query.category,
      collectionId: query.collection,
      window: range,
    });
    const groups = new Map<string, StAcc>();
    const total = newSt({ key: 'total', name: '', code: null, linked: true });
    for (const f of facts) {
      const opening = Prisma.Decimal.max(f.onHand.minus(f.qtySinceStart), 0);
      const closing = f.onHand.minus(f.qtySinceEnd);
      if (opening.isZero() && f.received.isZero() && f.sold.isZero()) continue;
      const k = rowKey(f, by);
      const g = groups.get(k.key) ?? newSt(k);
      groups.set(k.key, g);
      for (const acc of [g, total]) {
        acc.opening = acc.opening.plus(opening);
        acc.received = acc.received.plus(f.received);
        acc.sold = acc.sold.plus(f.sold);
        acc.closing = acc.closing.plus(closing);
      }
    }
    const rows = [...groups.values()]
      .sort((x, y) => y.sold.comparedTo(x.sold) || cmpName(x.k, y.k))
      .map(stDto);
    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      by,
      range: rangeDto(range),
      rows: rows.slice(0, cap),
      count: rows.length,
      total: stDto(total),
    };
  }

  // ── GMROI ─────────────────────────────────────────────────────────────

  async gmroi(
    businessId: string,
    query: RetailReportQueryDto,
    role: string,
    now: Date = new Date(),
    cap = RETAIL_ROW_CAP,
  ): Promise<RetailGmroiResponseDto> {
    this.assertRole(role);
    const { ctx, range, r } = await this.rangeFor(businessId, query, now);
    const by = query.by === 'variant' ? 'style' : (query.by ?? 'category');
    const run = limitConcurrency(dbFanoutLimit());
    const [facts, sales, options] = await Promise.all([
      stockFacts(this.prisma, {
        run,
        businessId,
        linkedOnly: true,
        categoryId: query.category,
        collectionId: query.collection,
        window: range,
        cogsCurrency: ctx.currency,
      }),
      run(() => salesByStyleVariant(this.prisma, r)),
      run(() => retailOptions(this.prisma, businessId)),
    ]);
    const names = nameIndex(facts, options.categories);
    const inScope = scopeFilter(facts, query);
    const groups = new Map<string, GmAcc>();
    let unmatched = ZERO();
    const total = newGm({ key: 'total', name: '', code: null, linked: true });
    const acc = (k: RetailRowKeyDto) => {
      const g = groups.get(k.key) ?? newGm(k);
      groups.set(k.key, g);
      return g;
    };
    for (const f of facts) {
      const g = acc(rowKey(f, by));
      const open = f.value.minus(f.valueSinceStart);
      const close = f.value.minus(f.valueSinceEnd);
      for (const x of [g, total]) {
        x.cogs = x.cogs.plus(f.cogs);
        x.opening = x.opening.plus(open);
        x.closing = x.closing.plus(close);
      }
    }
    const other = new Set<string>();
    for (const s of sales.rows) {
      if (s.currency !== ctx.currency) {
        other.add(s.currency);
        continue;
      }
      if (!inScope(s)) continue;
      // Margin needs the cost: a line whose style has no stock item of its
      // own (a service, a kit) is left out and reported, never counted as
      // pure margin.
      if (!names.styles.has(s.key)) {
        unmatched = unmatched.plus(s.net);
        continue;
      }
      const g = acc(saleKey(s, by, names));
      g.revenue = g.revenue.plus(s.net);
      total.revenue = total.revenue.plus(s.net);
    }
    // Days that have happened: a range ending after today isn't diluted.
    const days =
      daysBetween(range.from, range.to < r.today ? range.to : r.today) + 1;
    const rows = [...groups.values()]
      .filter(
        (g) =>
          !g.revenue.isZero() ||
          !g.cogs.isZero() ||
          g.opening.greaterThan(0) ||
          g.closing.greaterThan(0),
      )
      .sort((x, y) => y.revenue.comparedTo(x.revenue) || cmpName(x.k, y.k))
      .map((g) => gmDto(g, days));
    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      by,
      range: rangeDto(range),
      days,
      rows: rows.slice(0, cap),
      count: rows.length,
      total: gmDto(total, days),
      otherCurrencies: [...other].sort(),
      unmatchedRevenue: m(unmatched),
    };
  }

  // ── ABC ───────────────────────────────────────────────────────────────

  async abc(
    businessId: string,
    query: RetailReportQueryDto,
    role: string,
    now: Date = new Date(),
    cap = RETAIL_ROW_CAP,
  ): Promise<RetailAbcResponseDto> {
    this.assertRole(role);
    const t = parseAbc(query.a, query.b);
    if (!t) {
      throw new BadRequestException({
        code: 'REPORT_QUERY_INVALID',
        message: 'ABC thresholds must be above 0 and add up to 100 or less.',
      });
    }
    const { ctx, range, r } = await this.rangeFor(businessId, query, now);
    const by = query.by ?? 'style';
    const measure = query.measure ?? 'revenue';
    const run = limitConcurrency(dbFanoutLimit());
    const [facts, sales, options] = await Promise.all([
      stockFacts(this.prisma, {
        run,
        businessId,
        linkedOnly: true,
        categoryId: query.category,
        collectionId: query.collection,
        window: measure === 'margin' ? range : undefined,
        cogsCurrency: ctx.currency,
      }),
      run(() => salesByStyleVariant(this.prisma, r)),
      run(() => retailOptions(this.prisma, businessId)),
    ]);
    const names = nameIndex(facts, options.categories);
    const inScope = scopeFilter(facts, query);
    type Acc = { k: RetailRowKeyDto; value: Dec; units: Dec };
    const buckets = new Map<string, Map<string, Acc>>();
    const accOf = (currency: string, k: RetailRowKeyDto) => {
      const b = buckets.get(currency) ?? new Map<string, Acc>();
      buckets.set(currency, b);
      const a = b.get(k.key) ?? { k, value: ZERO(), units: ZERO() };
      b.set(k.key, a);
      return a;
    };
    for (const s of sales.rows) {
      if (measure === 'margin' && s.currency !== ctx.currency) continue;
      if (!inScope(s)) continue;
      // Margin needs the cost: lines without a stock-linked style are out.
      if (measure === 'margin' && !names.styles.has(s.key)) continue;
      const a = accOf(s.currency, saleKey(s, by, names));
      a.value = a.value.plus(s.net);
      a.units = a.units.plus(s.quantity);
    }
    if (measure === 'margin') {
      for (const f of facts) {
        if (f.cogs.isZero()) continue;
        const a = accOf(ctx.currency, rowKey(f, by));
        a.value = a.value.minus(f.cogs);
      }
    }
    const currencies: RetailAbcCurrencyDto[] = [...buckets.entries()].map(
      ([currency, b]) => {
        const accs = new Map([...b.values()].map((a) => [a.k.key, a]));
        const ranked = abcClassify(
          [...b.values()].map((a) => ({ key: a.k.key, value: a.value })),
          t,
        );
        const totalPos = ranked.reduce(
          (s, x) => (x.value.greaterThan(0) ? s.plus(x.value) : s),
          ZERO(),
        );
        const classes = (['A', 'B', 'C'] as AbcClass[]).map((abc) => {
          const xs = ranked.filter((x) => x.abc === abc);
          const v = xs.reduce((s, x) => s.plus(x.value), ZERO());
          return {
            abc,
            count: xs.length,
            value: m(v),
            share: totalPos.isZero()
              ? 0
              : Prisma.Decimal.max(v, 0)
                  .div(totalPos)
                  .toDecimalPlaces(4)
                  .toNumber(),
          };
        });
        return {
          currency,
          count: ranked.length,
          total: m(ranked.reduce((s, x) => s.plus(x.value), ZERO())),
          classes,
          rows: ranked.slice(0, cap).map((x) => {
            const a = accs.get(x.key);
            return {
              ...a.k,
              rank: x.rank,
              value: m(x.value),
              units: num(a.units),
              share: x.share,
              cumulative: x.cumulative,
              abc: x.abc,
            };
          }),
        };
      },
    );
    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      by,
      range: rangeDto(range),
      measure,
      thresholds: { a: t.a, b: t.b, c: Number((100 - t.a - t.b).toFixed(2)) },
      currencies: sortCurrencies(ctx.currency, currencies),
    };
  }

  // ── Size curve ────────────────────────────────────────────────────────

  async sizeCurve(
    businessId: string,
    query: RetailReportQueryDto,
    role: string,
    now: Date = new Date(),
  ): Promise<RetailSizeCurveResponseDto> {
    this.assertRole(role);
    const axis = query.axis ?? 'size';
    const { range, r } = await this.rangeFor(businessId, query, now);
    const f = { itemId: query.item, categoryId: query.category };
    const run = limitConcurrency(dbFanoutLimit());
    const [facts, values, sales] = await Promise.all([
      stockFacts(this.prisma, {
        run,
        businessId,
        axis,
        linkedOnly: true,
        ...f,
      }),
      run(() => variantAxisValues(this.prisma, businessId, axis, f)),
      run(() => salesByStyleVariant(this.prisma, r)),
    ]);
    const byVariant = new Map(values.map((v) => [v.variantId, v]));
    const sizes = new Map<string, { order: number; sold: Dec; onHand: Dec }>();
    const slot = (size: string, order: number) => {
      const s = sizes.get(size) ?? { order, sold: ZERO(), onHand: ZERO() };
      s.order = Math.min(s.order, order);
      sizes.set(size, s);
      return s;
    };
    let unsizedSold = ZERO();
    let unsizedOnHand = ZERO();
    for (const s of sales.rows) {
      const v = s.variantId ? byVariant.get(s.variantId) : undefined;
      if (!v) continue;
      if (v.value === null) unsizedSold = unsizedSold.plus(s.quantity);
      else
        slot(v.value, v.order).sold = slot(v.value, v.order).sold.plus(
          s.quantity,
        );
    }
    for (const x of facts) {
      if (!x.variantId || !byVariant.has(x.variantId)) continue;
      if (x.axisValue === null) unsizedOnHand = unsizedOnHand.plus(x.onHand);
      else {
        const s = slot(x.axisValue, x.variantOrder ?? 0);
        s.onHand = s.onHand.plus(x.onHand);
      }
    }
    const rows = sizeCurve(
      // Sizes with nothing sold and nothing on hand (e.g. never-stocked
      // variants) say nothing about the curve.
      [...sizes.entries()]
        .filter(([, s]) => !s.sold.isZero() || !s.onHand.isZero())
        .map(([size, s]) => ({
          size,
          order: s.order,
          sold: s.sold,
          onHand: s.onHand,
        })),
    );
    const styleFact = query.item
      ? facts.find((x) => x.itemId === query.item)
      : undefined;
    const catFact = query.category
      ? facts.find((x) => x.categoryId === query.category)
      : undefined;
    return {
      asOf: now.toISOString(),
      range: rangeDto(range),
      axis,
      item: query.item
        ? { id: query.item, name: styleFact?.styleName ?? '' }
        : null,
      category: query.category
        ? { id: query.category, name: catFact?.categoryName ?? '' }
        : null,
      rows,
      totalSold: num(
        [...sizes.values()].reduce((t, x) => t.plus(x.sold), ZERO()),
      ),
      totalOnHand: num(
        [...sizes.values()].reduce((t, x) => t.plus(x.onHand), ZERO()),
      ),
      unsizedSold: num(unsizedSold),
      unsizedOnHand: num(unsizedOnHand),
    };
  }

  // ── CSV ───────────────────────────────────────────────────────────────

  /** The whole report (no row cap) as CSV rows, first line naming it. */
  async csv(
    report: RetailReport,
    businessId: string,
    query: RetailReportQueryDto,
    role: string,
    now: Date = new Date(),
  ): Promise<RetailCsv> {
    const all = Number.MAX_SAFE_INTEGER;
    const key = (x: RetailRowKeyDto) => [x.name, x.code ?? ''];
    switch (report) {
      case 'valuation': {
        const v = await this.valuation(businessId, query, role, now, all);
        return {
          preamble: `Stock valuation at weighted average cost (${v.currency}), as of ${v.asOf}`,
          headers: [
            'Name',
            'Code',
            'Stock items',
            'On hand',
            'Value',
            'Currency',
          ],
          rows: [
            ...v.rows.map((x) => [
              ...key(x),
              x.items,
              x.onHand,
              x.value.toFixed(2),
              v.currency,
            ]),
            [
              'Total',
              '',
              v.totalItems,
              v.totalOnHand,
              v.totalValue.toFixed(2),
              v.currency,
            ],
          ],
          from: null,
          to: null,
        };
      }
      case 'ageing': {
        const a = await this.ageing(businessId, query, role, now, all);
        return {
          preamble: `Stock ageing by receipt date (FIFO layers, valued at weighted average cost, ${a.currency}), as of ${a.asOf}`,
          headers: [
            'Name',
            'Code',
            'On hand',
            'Value',
            ...a.buckets.flatMap((b) => [`${b} days units`, `${b} days value`]),
            'No receipt on record units',
            'No receipt on record value',
          ],
          rows: [...a.rows, { ...a.total, name: 'Total', code: null }].map(
            (x) => [
              ...key(x),
              x.onHand,
              x.value.toFixed(2),
              ...x.bucketQty.flatMap((q, i) => [
                q,
                x.bucketValue[i].toFixed(2),
              ]),
              x.unknownQty,
              x.unknownValue.toFixed(2),
            ],
          ),
          from: null,
          to: null,
        };
      }
      case 'sell-through': {
        const s = await this.sellThrough(businessId, query, role, now, all);
        return {
          preamble: `Sell-through ${s.range.from} to ${s.range.to} (${s.range.timeZone})`,
          headers: [
            'Name',
            'Code',
            'Opening',
            'Received',
            'Sold',
            'Closing',
            'Sell-through %',
          ],
          rows: [...s.rows, { ...s.total, name: 'Total', code: null }].map(
            (x) => [
              ...key(x),
              x.opening,
              x.received,
              x.sold,
              x.closing,
              x.sellThrough === null ? '' : (x.sellThrough * 100).toFixed(2),
            ],
          ),
          from: s.range.from,
          to: s.range.to,
        };
      }
      case 'gmroi': {
        const g = await this.gmroi(businessId, query, role, now, all);
        return {
          preamble: `GMROI ${g.range.from} to ${g.range.to} (${g.range.timeZone}), ${g.currency}`,
          headers: [
            'Name',
            'Code',
            'Sales after line discounts',
            'Cost of sales',
            'Gross margin',
            'Margin %',
            'Opening stock value',
            'Closing stock value',
            'Average inventory',
            'GMROI',
            'GMROI annualised',
          ],
          rows: [...g.rows, { ...g.total, name: 'Total', code: null }].map(
            (x) => [
              ...key(x),
              x.revenue.toFixed(2),
              x.cogs.toFixed(2),
              x.margin.toFixed(2),
              x.marginPct === null ? '' : (x.marginPct * 100).toFixed(2),
              x.openingValue.toFixed(2),
              x.closingValue.toFixed(2),
              x.averageInventory.toFixed(2),
              x.gmroi === null ? '' : x.gmroi.toFixed(2),
              x.gmroiAnnualised === null ? '' : x.gmroiAnnualised.toFixed(2),
            ],
          ),
          from: g.range.from,
          to: g.range.to,
        };
      }
      case 'abc': {
        const a = await this.abc(businessId, query, role, now, all);
        return {
          preamble: `ABC by ${a.measure} ${a.range.from} to ${a.range.to} (${a.range.timeZone}), A ${a.thresholds.a}% / B ${a.thresholds.b}% / C ${a.thresholds.c}%`,
          headers: [
            'Currency',
            'Rank',
            'Class',
            'Name',
            'Code',
            'Units',
            'Value',
            'Share %',
            'Cumulative %',
          ],
          rows: a.currencies.flatMap((c) =>
            c.rows.map((x) => [
              c.currency,
              x.rank,
              x.abc,
              ...key(x),
              x.units,
              x.value.toFixed(2),
              (x.share * 100).toFixed(2),
              (x.cumulative * 100).toFixed(2),
            ]),
          ),
          from: a.range.from,
          to: a.range.to,
        };
      }
      case 'size-curve': {
        const s = await this.sizeCurve(businessId, query, role, now);
        const pct = (v: number | null) =>
          v === null ? '' : (v * 100).toFixed(2);
        return {
          preamble: `Size curve (${s.axis}) ${s.range.from} to ${s.range.to} (${s.range.timeZone})${s.item ? `, style ${s.item.name}` : ''}${s.category ? `, category ${s.category.name}` : ''}`,
          headers: [
            'Size',
            'Units sold',
            'Sold %',
            'On hand',
            'Stock %',
            'Gap (pts)',
          ],
          rows: s.rows.map((x) => [
            x.size,
            x.sold,
            pct(x.soldShare),
            x.onHand,
            pct(x.stockShare),
            x.gapPts === null ? '' : x.gapPts.toFixed(2),
          ]),
          from: s.range.from,
          to: s.range.to,
        };
      }
    }
  }
}

// ── Folding helpers (exported for the spec) ─────────────────────────────

/** A stock item's row identity for a grouping. */
export function rowKey(f: StockFact, by: RetailGrouping): RetailRowKeyDto {
  const linked = f.itemId !== null;
  if (by === 'category') {
    return linked && f.categoryId
      ? {
          key: f.categoryId,
          name: f.categoryName ?? '',
          code: null,
          linked: true,
        }
      : {
          key: `stock:${f.stockCategory}`,
          name: f.stockCategory,
          code: null,
          linked: false,
        };
  }
  if (by === 'style') {
    return linked
      ? {
          key: f.itemId,
          name: f.styleName ?? '',
          code: f.styleCode,
          linked: true,
        }
      : { key: `sku:${f.sku}`, name: f.name, code: f.sku, linked: false };
  }
  return {
    key: f.variantId ?? f.itemId ?? `sku:${f.sku}`,
    name: f.name,
    code: f.sku,
    linked,
  };
}

interface NameIndex {
  styles: Map<
    string,
    { name: string; code: string | null; categoryId: string | null }
  >;
  variants: Map<string, { name: string; sku: string }>;
  categories: Map<string, string>;
}

function nameIndex(
  facts: readonly StockFact[],
  categories: ReadonlyArray<{ id: string; name: string }>,
): NameIndex {
  const idx: NameIndex = {
    styles: new Map(),
    variants: new Map(),
    categories: new Map(categories.map((c) => [c.id, c.name])),
  };
  for (const f of facts) {
    if (f.itemId && !idx.styles.has(f.itemId)) {
      idx.styles.set(f.itemId, {
        name: f.styleName ?? '',
        code: f.styleCode,
        categoryId: f.categoryId,
      });
    }
    if (f.variantId)
      idx.variants.set(f.variantId, { name: f.name, sku: f.sku });
    if (f.categoryId && f.categoryName)
      idx.categories.set(f.categoryId, f.categoryName);
  }
  return idx;
}

/** A sales row's identity for a grouping (keys agree with `rowKey` for linked stock). */
export function saleKey(
  s: RetailSalesRow,
  by: RetailGrouping,
  idx: NameIndex,
): RetailRowKeyDto {
  if (by === 'category') return saleCategoryKey(s, idx);
  if (by === 'style') return saleStyleKey(s, idx);
  return saleVariantKey(s, idx);
}

function saleCategoryKey(s: RetailSalesRow, idx: NameIndex): RetailRowKeyDto {
  const cat = idx.styles.get(s.key)?.categoryId ?? s.categoryId;
  if (!cat) return { key: 'none', name: '', code: null, linked: false };
  return {
    key: cat,
    name: idx.categories.get(cat) ?? '',
    code: null,
    linked: true,
  };
}

function saleStyleKey(s: RetailSalesRow, idx: NameIndex): RetailRowKeyDto {
  const style = idx.styles.get(s.key);
  return {
    key: s.key,
    name: style?.name || s.name || '',
    code: style?.code ?? null,
    linked: !!style,
  };
}

function saleVariantKey(s: RetailSalesRow, idx: NameIndex): RetailRowKeyDto {
  const v = s.variantId ? idx.variants.get(s.variantId) : undefined;
  return {
    key: s.variantId ?? s.key,
    name: v?.name ?? s.name ?? '',
    code: v?.sku ?? null,
    linked: !!v,
  };
}

/**
 * Category/collection filters for sales rows: a sales row is in scope when
 * its style is among the filtered stock facts (a collection is a set of
 * styles), or, for a category filter only, when the line's category is it.
 */
function scopeFilter(
  facts: readonly StockFact[],
  q: RetailReportQueryDto,
): (s: RetailSalesRow) => boolean {
  if (!q.category && !q.collection) return () => true;
  const styles = new Set(facts.map((f) => f.itemId).filter(Boolean));
  return (s) =>
    styles.has(s.key) ||
    (!q.collection && !!q.category && s.categoryId === q.category);
}

export function foldValuation(
  facts: readonly StockFact[],
  by: RetailGrouping,
): RetailValuationRowDto[] {
  const g = new Map<
    string,
    { k: RetailRowKeyDto; items: number; onHand: Dec; value: Dec; neg: number }
  >();
  for (const f of facts) {
    const k = rowKey(f, by);
    const a = g.get(k.key) ?? {
      k,
      items: 0,
      onHand: ZERO(),
      value: ZERO(),
      neg: 0,
    };
    g.set(k.key, a);
    a.items += 1;
    a.onHand = a.onHand.plus(f.onHand);
    a.value = a.value.plus(f.value);
    if (f.onHand.lessThan(0)) a.neg += 1;
  }
  return [...g.values()]
    .sort((x, y) => y.value.comparedTo(x.value) || cmpName(x.k, y.k))
    .map((a) => ({
      ...a.k,
      items: a.items,
      onHand: num(a.onHand),
      value: m(a.value),
      negativeItems: a.neg,
    }));
}

function cmpName(a: RetailRowKeyDto, b: RetailRowKeyDto): number {
  return a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
}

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

interface AgeAcc {
  k: RetailRowKeyDto;
  onHand: Dec;
  value: Dec;
  qty: Dec[];
  val: Dec[];
  unknownQty: Dec;
  unknownValue: Dec;
  oldest: number | null;
}
const newAge = (k: RetailRowKeyDto, n: number): AgeAcc => ({
  k,
  onHand: ZERO(),
  value: ZERO(),
  qty: Array.from({ length: n }, ZERO),
  val: Array.from({ length: n }, ZERO),
  unknownQty: ZERO(),
  unknownValue: ZERO(),
  oldest: null,
});
function addAge(
  acc: AgeAcc,
  f: StockFact,
  a: ReturnType<typeof fifoAgeing>,
): void {
  acc.onHand = acc.onHand.plus(f.onHand);
  acc.value = acc.value.plus(f.value);
  a.qty.forEach((q, i) => (acc.qty[i] = acc.qty[i].plus(q)));
  a.value.forEach((v, i) => (acc.val[i] = acc.val[i].plus(v)));
  acc.unknownQty = acc.unknownQty.plus(a.unknownQty);
  acc.unknownValue = acc.unknownValue.plus(a.unknownValue);
  if (a.oldestDays !== null)
    acc.oldest = Math.max(acc.oldest ?? 0, a.oldestDays);
}
const ageDto = (a: AgeAcc): RetailAgeingRowDto => ({
  ...a.k,
  onHand: num(a.onHand),
  value: m(a.value),
  bucketQty: a.qty.map(num),
  bucketValue: a.val.map(m),
  unknownQty: num(a.unknownQty),
  unknownValue: m(a.unknownValue),
  oldestDays: a.oldest,
});

interface StAcc {
  k: RetailRowKeyDto;
  opening: Dec;
  received: Dec;
  sold: Dec;
  closing: Dec;
}
const newSt = (k: RetailRowKeyDto): StAcc => ({
  k,
  opening: ZERO(),
  received: ZERO(),
  sold: ZERO(),
  closing: ZERO(),
});
const stDto = (a: StAcc): RetailSellThroughRowDto => ({
  ...a.k,
  opening: num(a.opening),
  received: num(a.received),
  sold: num(a.sold),
  closing: num(a.closing),
  sellThrough: sellThrough(a),
});

interface GmAcc {
  k: RetailRowKeyDto;
  revenue: Dec;
  cogs: Dec;
  opening: Dec;
  closing: Dec;
}
const newGm = (k: RetailRowKeyDto): GmAcc => ({
  k,
  revenue: ZERO(),
  cogs: ZERO(),
  opening: ZERO(),
  closing: ZERO(),
});
function gmDto(a: GmAcc, days: number): RetailGmroiRowDto {
  const g = gmroi({
    revenue: a.revenue,
    cogs: a.cogs,
    openingValue: a.opening,
    closingValue: a.closing,
  });
  return {
    ...a.k,
    revenue: m(a.revenue),
    cogs: m(a.cogs),
    margin: m(g.margin),
    marginPct: g.marginPct,
    openingValue: m(Prisma.Decimal.max(a.opening, 0)),
    closingValue: m(Prisma.Decimal.max(a.closing, 0)),
    averageInventory: m(g.averageInventory),
    gmroi: g.gmroi,
    gmroiAnnualised: annualise(g.gmroi, days),
  };
}
