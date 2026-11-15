import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma';
import { withCatalogScope } from 'src/modules/catalog';
import {
  customerPhoneWhere,
  resolveCustomerPhoneOrThrow,
} from 'src/lib/crypto/customer-pii';
import { creditUsable } from 'src/lib/orders/return-credit';
import type {
  CustomerReturnCreditsResponseDto,
  FindReturnBillsQueryDto,
  FindReturnBillsResponseDto,
  ReturnBillDto,
} from './dto';

/** CQ-14: how far back a bill search looks when no `from` is given. */
export const FIND_DEFAULT_DAYS = 90;
/** CQ-14: the widest window one search may span. */
export const FIND_MAX_DAYS = 366;
const FIND_DEFAULT_LIMIT = 20;
/** Credits listed per customer on the pay screen (more: scan the slip). */
const CREDITS_PAGE = 20;
const DAY_MS = 86_400_000;
/** At most this many catalog rows may share one barcode (scope + brand). */
const BARCODE_TARGETS_MAX = 10;
/** At most this many customers may share one phone (one, normally). */
const PHONE_CUSTOMERS_MAX = 5;
/** Order payment states a return can be made from (as `ReturnsService`). */
const RETURNABLE_PAYMENT_STATUSES = ['paid', 'partially_refunded'];
/** Names shown per bill in the results. */
const PREVIEW_NAMES = 3;

/** The created-at window of a search: `[from, to)`. */
export interface FindWindow {
  from: Date;
  to: Date;
}

/** What a barcode names in this business's catalogs. */
export interface BarcodeTargets {
  variantIds: string[];
  itemIds: string[];
}

interface OrderRowForFind {
  id: string;
  orderNumber: string;
  invoiceNumber: string | null;
  createdAt: Date;
  currency: string;
  paymentStatus: string;
  customerId: string | null;
  items: Prisma.JsonValue;
  pricing: Prisma.JsonValue;
}

const ORDER_FIND_SELECT = {
  id: true,
  orderNumber: true,
  invoiceNumber: true,
  createdAt: true,
  currency: true,
  paymentStatus: true,
  customerId: true,
  items: true,
  pricing: true,
} as const;

/**
 * CQ-14 (V-4, V-5): find the bill to return without its invoice number,
 * and the exchange credits a customer holds.
 *
 *  - **By phone** through the encrypted Customer's blind index
 *    (`customerPhoneWhere`): never an equality on ciphertext, and the
 *    number is neither logged nor echoed back.
 *  - **By customer** id, scoped by the business like every order read.
 *  - **By barcode**: the code resolves to the variants and items of this
 *    business's catalogs (`catalog_scope`), then to the bills whose lines
 *    carry one, by JSONB containment on `orders.items` (GIN
 *    `jsonb_path_ops`, migration `cq14_orders_items_gin`).
 *
 * Only bills a return can be made from (completed, paid or partly
 * refunded, not an aggregator's), created inside a bounded window (the
 * last 90 days by default, at most a year), newest first, a page at a time.
 */
@Injectable()
export class ReturnsLookupService {
  constructor(private readonly prisma: PrismaService) {}

  /** The search window: `from`..`to` (ISO instants), the last 90 days by default. */
  static windowOf(
    q: { from?: string; to?: string },
    now: Date = new Date(),
  ): FindWindow {
    const to = q.to ? new Date(q.to) : now;
    const from = q.from
      ? new Date(q.from)
      : new Date(to.getTime() - FIND_DEFAULT_DAYS * DAY_MS);
    const problem = windowProblem(from, to);
    if (problem) {
      throw new BadRequestException({
        code: 'INVALID_DATE_RANGE',
        message: problem,
      });
    }
    return { from, to };
  }

  /** `POST …/returns/find`: the bills that match, newest first. */
  async findBills(
    businessId: string,
    q: FindReturnBillsQueryDto,
    actor: { userId?: string } = {},
    now: Date = new Date(),
  ): Promise<FindReturnBillsResponseDto> {
    const found = await this.searchBills(businessId, q, now);
    await this.recordSearch(businessId, q, actor, found.bills.length > 0);
    return found;
  }

  /**
   * Who searched, by what and whether anything matched: ids and flags only,
   * never the phone or barcode (compliance PR-1).
   */
  private async recordSearch(
    businessId: string,
    q: FindReturnBillsQueryDto,
    actor: { userId?: string },
    hit: boolean,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId: actor.userId ?? null,
        action: 'returns.find',
        resource: 'order',
        details: {
          byPhone: !!q.phone,
          byCustomer: !!q.customerId,
          byBarcode: !!q.barcode,
          hit,
        },
      },
    });
  }

  private async searchBills(
    businessId: string,
    q: FindReturnBillsQueryDto,
    now: Date,
  ): Promise<FindReturnBillsResponseDto> {
    assertHasTerm(q);
    const window = ReturnsLookupService.windowOf(q, now);
    const page = {
      take: (q.limit ?? FIND_DEFAULT_LIMIT) + 1,
      skip: q.offset ?? 0,
    };
    const customerIds = await this.customerIdsFor(businessId, q);
    if (customerIds?.length === 0) return NO_BILLS;
    const rows = q.barcode
      ? await this.ordersByBarcode(businessId, q, {
          window,
          customerIds,
          ...page,
        })
      : await this.prisma.order.findMany({
          where: {
            ...returnableWhere(businessId, window),
            customerId: { in: customerIds ?? [] },
          },
          select: ORDER_FIND_SELECT,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          ...page,
        });
    const limit = page.take - 1;
    return {
      bills: rows.slice(0, limit).map(billOf),
      hasMore: rows.length > limit,
      from: window.from,
      to: window.to,
    };
  }

  /** The barcode's variants/items, then the bills that sold one (none: no bills). */
  private async ordersByBarcode(
    businessId: string,
    q: { barcode?: string },
    o: {
      window: FindWindow;
      customerIds: string[] | null;
      take: number;
      skip: number;
    },
  ): Promise<OrderRowForFind[]> {
    const targets = await this.barcodeTargets(businessId, q);
    if (!targets.variantIds.length && !targets.itemIds.length) return [];
    return this.ordersWithLines(businessId, targets, o);
  }

  /**
   * The customers a phone and/or customer id name in this business; null
   * when the search names no customer. `[]` = none matched (no bills).
   */
  private async customerIdsFor(
    businessId: string,
    q: { phone?: string; customerId?: string },
  ): Promise<string[] | null> {
    if (!q.phone && !q.customerId) return null;
    const where: Prisma.CustomerWhereInput = { businessId };
    if (q.phone) {
      // 400 CUSTOMER_PHONE_INVALID for a number that won't parse.
      Object.assign(
        where,
        customerPhoneWhere(resolveCustomerPhoneOrThrow(q.phone)),
      );
    }
    if (q.customerId) where.id = q.customerId;
    const rows = await this.prisma.customer.findMany({
      where,
      select: { id: true },
      take: PHONE_CUSTOMERS_MAX,
    });
    return rows.map((r) => r.id);
  }

  /** The variants and items carrying `code` in this business's catalogs. */
  async barcodeTargets(
    businessId: string,
    q: { barcode?: string },
  ): Promise<BarcodeTargets> {
    const code = q.barcode ?? '';
    const rows = await this.prisma.$queryRaw<
      { kind: 'variant' | 'item'; id: string }[]
    >(
      withCatalogScope(
        businessId,
        Prisma.sql`SELECT 'variant' AS kind, v.id
                     FROM catalog_variants v
                     JOIN catalog_scope s ON s.id = v.catalog_id
                    WHERE v.barcode = ${code}
                   UNION ALL
                   SELECT 'item' AS kind, ci.id
                     FROM catalog_items ci
                     JOIN catalog_scope s ON s.id = ci.catalog_id
                    WHERE ci.barcode = ${code}
                   LIMIT ${BARCODE_TARGETS_MAX}`,
      ),
    );
    const found = {
      variantIds: rows.filter((r) => r.kind === 'variant').map((r) => r.id),
      itemIds: rows.filter((r) => r.kind === 'item').map((r) => r.id),
    };
    const old = await this.aliasedTargets(businessId, found);
    return {
      variantIds: [...new Set([...found.variantIds, ...old.variantIds])],
      itemIds: [...new Set([...found.itemIds, ...old.itemIds])],
    };
  }

  /**
   * ML-5 / CAT-8b: bills from before an item was shared with all locations
   * (or adopted) name its old item and variant ids; the alias maps them to
   * the brand item the barcode finds today. One statement, on the
   * business's aliases only.
   */
  private async aliasedTargets(
    businessId: string,
    found: BarcodeTargets,
  ): Promise<BarcodeTargets> {
    if (!found.variantIds.length && !found.itemIds.length) {
      return { variantIds: [], itemIds: [] };
    }
    const rows = await this.prisma.$queryRaw<
      { kind: 'variant' | 'item'; id: string }[]
    >(Prisma.sql`SELECT 'item' AS kind, a.alias_id AS id
        FROM catalog_item_aliases a
       WHERE a.business_id = ${businessId}
         AND a.item_id = ANY(${found.itemIds}::text[])
      UNION ALL
      SELECT 'variant' AS kind, m.key AS id
        FROM catalog_item_aliases a
        CROSS JOIN LATERAL jsonb_each_text(a.option_map) m
       WHERE a.business_id = ${businessId}
         AND m.value = ANY(${found.variantIds}::text[])`);
    return {
      variantIds: rows.filter((r) => r.kind === 'variant').map((r) => r.id),
      itemIds: rows.filter((r) => r.kind === 'item').map((r) => r.id),
    };
  }

  /**
   * Returnable bills of this business whose lines sold one of `targets`:
   * `items @> '[{"variantId": …}]'` (or `menuItemId` for an item without
   * variants), the containment the GIN `jsonb_path_ops` index answers.
   */
  private async ordersWithLines(
    businessId: string,
    targets: BarcodeTargets,
    o: {
      window: FindWindow;
      customerIds: string[] | null;
      take: number;
      skip: number;
    },
  ): Promise<OrderRowForFind[]> {
    const probes = containmentProbes(targets).map(
      (probe) => Prisma.sql`o.items @> ${probe}::jsonb`,
    );
    const ids = await this.prisma.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT o.id
                   FROM orders o
                  WHERE o.business_id = ${businessId}
                    AND o.deleted_at IS NULL
                    AND o.status = 'completed'
                    AND o.order_source <> 'aggregator'
                    AND o.payment_status IN (${Prisma.join(RETURNABLE_PAYMENT_STATUSES)})
                    AND o.created_at >= ${o.window.from}
                    AND o.created_at < ${o.window.to}
                    AND (${Prisma.join(probes, ' OR ')})
                    ${
                      o.customerIds
                        ? Prisma.sql`AND o.customer_id IN (${Prisma.join(o.customerIds)})`
                        : Prisma.empty
                    }
                  ORDER BY o.created_at DESC, o.id DESC
                  LIMIT ${o.take} OFFSET ${o.skip}`,
    );
    if (!ids.length) return [];
    const rows = (await this.prisma.order.findMany({
      where: { businessId, id: { in: ids.map((r) => r.id) } },
      select: ORDER_FIND_SELECT,
    })) as OrderRowForFind[];
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((r) => byId.get(r.id)).filter((r) => !!r);
  }

  /**
   * CQ-14 (V-4): the exchange credits a customer of this business holds:
   * returns whose bill names that customer and still have a balance,
   * soonest to expire first, then the oldest; 20 at most (`hasMore`).
   * Spent and expired credits are left out.
   */
  async customerCredits(
    businessId: string,
    q: { customerId: string },
    now: Date = new Date(),
  ): Promise<CustomerReturnCreditsResponseDto> {
    const { customerId } = q;
    const rows = await this.prisma.salesReturn.findMany({
      where: {
        businessId,
        creditBalance: { gt: 0 },
        OR: [{ creditExpiresAt: null }, { creditExpiresAt: { gt: now } }],
        order: { businessId, customerId, deletedAt: null },
      },
      select: {
        id: true,
        orderId: true,
        currency: true,
        creditAmount: true,
        creditBalance: true,
        creditExpiresAt: true,
        createdAt: true,
        order: { select: { orderNumber: true, invoiceNumber: true } },
      },
      // Soonest to expire first (never-expiring last), then the oldest.
      orderBy: [
        { creditExpiresAt: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'asc' },
      ],
      take: CREDITS_PAGE + 1,
    });
    return {
      hasMore: rows.length > CREDITS_PAGE,
      credits: rows.slice(0, CREDITS_PAGE).map((r) => {
        const view = {
          creditBalance: round2(Number(r.creditBalance ?? 0)),
          expiresAt: r.creditExpiresAt,
        };
        return {
          creditId: r.id,
          orderId: r.orderId,
          orderNumber: r.order.orderNumber,
          invoiceNumber: r.order.invoiceNumber,
          currency: r.currency,
          creditAmount: round2(Number(r.creditAmount ?? 0)),
          creditBalance: view.creditBalance,
          expiresAt: r.creditExpiresAt,
          usable: creditUsable(view, now),
          createdAt: r.createdAt,
        };
      }),
    };
  }
}

const NO_BILLS: FindReturnBillsResponseDto = {
  bills: [],
  hasMore: false,
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** 400 `RETURN_FIND_TERM_REQUIRED` unless the search names something. */
function assertHasTerm(q: FindReturnBillsQueryDto): void {
  if ([q.phone, q.customerId, q.barcode].some(Boolean)) return;
  throw new BadRequestException({
    code: 'RETURN_FIND_TERM_REQUIRED',
    message: 'Give a phone number, a customer or a barcode to search by.',
  });
}

/** Why a search window can't be used, or null. */
function windowProblem(from: Date, to: Date): string | null {
  const span = to.getTime() - from.getTime();
  if (Number.isNaN(span)) return 'Dates must be ISO 8601 instants.';
  if (span <= 0) return '`from` must be before `to`.';
  if (span > FIND_MAX_DAYS * DAY_MS) {
    return `Search at most ${FIND_MAX_DAYS} days at a time.`;
  }
  return null;
}

function returnableWhere(
  businessId: string,
  window: FindWindow,
): Prisma.OrderWhereInput {
  return {
    businessId,
    deletedAt: null,
    status: 'completed',
    orderSource: { not: 'aggregator' },
    paymentStatus: { in: RETURNABLE_PAYMENT_STATUSES },
    createdAt: { gte: window.from, lt: window.to },
  };
}

/** One JSONB containment probe per variant / item the barcode names. */
export function containmentProbes(targets: BarcodeTargets): string[] {
  return [
    ...targets.variantIds.map((id) => JSON.stringify([{ variantId: id }])),
    ...targets.itemIds.map((id) => JSON.stringify([{ menuItemId: id }])),
  ];
}

interface LineLike {
  name?: unknown;
  quantity?: unknown;
}

/** A bill as the search lists it: numbers, date, per-bill total, a few names. */
export function billOf(row: OrderRowForFind): ReturnBillDto {
  const lines = Array.isArray(row.items) ? (row.items as LineLike[]) : [];
  const pricing = (row.pricing ?? {}) as { total?: unknown };
  return {
    orderId: row.id,
    orderNumber: row.orderNumber,
    invoiceNumber: row.invoiceNumber,
    createdAt: row.createdAt,
    currency: row.currency,
    paymentStatus: row.paymentStatus,
    total: round2(Number(pricing.total ?? 0)),
    itemCount: lines.reduce((n, l) => n + (Number(l?.quantity) || 0), 0),
    itemNames: lines
      .map((l) => (typeof l?.name === 'string' ? l.name : ''))
      .filter(Boolean)
      .slice(0, PREVIEW_NAMES),
    hasCustomer: !!row.customerId,
  };
}
