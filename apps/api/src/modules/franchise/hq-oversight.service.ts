import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma';
import { TenantContext } from 'src/lib/tenant';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import {
  franchiseRoleSeesMoney,
  hqScope,
  type HqOutlet,
} from 'src/lib/franchise';
import {
  addDaysInTz,
  formatDateOnlyInTz,
  isValidTimeZone,
  startOfDayInTz,
} from 'src/lib/common/utils/date.util';
import { hqOutletLinks } from './hq-outlet-access';
import {
  aggregateHqTransfers,
  type HqTransferDbRow,
  type HqTransferOutletCtx,
  type HqTransferParty,
} from './hq-transfers';
import {
  aggregateHqPurchasing,
  type HqOpenBillRow,
  type HqPoRow,
  type HqReceiptRow,
  type HqSupplierRow,
  type HqSupplierSumRow,
} from './hq-purchasing';
import {
  aggregateHqCentralPos,
  type HqCentralPoAllocRow,
  type HqCentralPoHeadRow,
  type HqCentralPoMoveRow,
} from './hq-central-pos';
import {
  HQ_CENTRAL_PO_LIMIT,
  HQ_TRANSFER_DAYS_DEFAULT,
  HQ_TRANSFER_PAGE_DEFAULT,
  type HqCentralPoDto,
  type HqOutletLinkDto,
  type HqOversightOutletDto,
  type HqPurchasingDto,
  type HqPurchasingQueryDto,
  type HqTransfersDto,
  type HqTransfersQueryDto,
} from './dto/hq-oversight.dto';

/** Open PO states: goods still due (RX-03 approval included). */
const OPEN_PO = ['pending_approval', 'sent', 'partially_received'] as const;
const LIVE_TRANSFER = [
  'requested',
  'approved',
  'in_transit',
  'partially_received',
] as const;

/**
 * RX-43 — HQ stock-transfer oversight and the HQ purchasing view
 * (retail-erp-plan §6 M2, lane B).
 *
 * Tenant model, as RX-37: every read starts from `hqScope` (franchise
 * active, caller an active member, area managers narrowed to their
 * `franchise_user_outlets`, caller ids intersected) and reads only
 * `scope.reportable` (covered or in grace, RX-36); outlets not on Enterprise
 * are named in `notCovered`, never read. Several outlets' rows are read on
 * purpose, so each statement runs inside `TenantContext.runCrossTenant` and
 * filters on the scope's ids (`business_id = ANY(...)`, a transfer also by
 * `to_business_id`). A fixed number of statements whatever the outlet count.
 *
 * Transfers: a transfer counts for an in-scope side started after that
 * outlet joined (`hq-transfers.ts`); the other party, when outside the
 * caller's scope, is named on the row (it is on the outlet's own document)
 * and never gets a row or figure of its own.
 *
 * Purchasing: franchisee outlets whose owner shares only the HQ console
 * (`hq_access = console`: sales, menu, activity) keep their buying and
 * supplier debts to themselves; they are named in `consoleOnly`.
 * Purchasing is a snapshot of what is open now (like RX-37 stock), not
 * clipped at the join: payables must equal the outlet's own Payables
 * screen, so an opening balance, bills and open POs from before the outlet
 * joined count as they stand. "On order" is what open PO lines still have
 * to receive (incl. their tax), so it never double-counts goods received
 * and waiting for a bill.
 *
 * Money: per outlet in its own currency, totals per currency, never summed
 * across currencies; null (counts only) without `franchiseRoleSeesMoney`.
 */
@Injectable()
export class HqOversightService {
  constructor(private readonly prisma: PrismaService) {}

  private async scope(
    franchiseId: string,
    userId: string,
    businessId: string | undefined,
    now: Date,
  ) {
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      activeOnly: true,
      now,
      ...(businessId ? { businessIds: [businessId] } : {}),
    });
    return {
      scope,
      money: franchiseRoleSeesMoney(scope.role),
      notCovered: scope.uncovered.map((o) => ({
        businessId: o.businessId,
        name: o.name,
      })),
    };
  }

  private static outletDto(
    o: HqOutlet,
    links: ReadonlyMap<string, HqOutletLinkDto>,
  ): HqOversightOutletDto {
    return {
      businessId: o.businessId,
      name: o.name,
      kind: o.kind === 'warehouse' ? 'warehouse' : 'store',
      currency: o.currency,
      coverage: o.coverage === 'grace' ? 'grace' : 'covered',
      graceUntil: o.graceUntil?.toISOString() ?? null,
      link: links.get(o.businessId) ?? null,
    };
  }

  // ── Transfers ───────────────────────────────────────────────────────

  async transfers(
    franchiseId: string,
    userId: string,
    query: HqTransfersQueryDto = {},
    now: Date = new Date(),
  ): Promise<HqTransfersDto> {
    const { scope, money, notCovered } = await this.scope(
      franchiseId,
      userId,
      query.businessId,
      now,
    );
    const days = query.days ?? HQ_TRANSFER_DAYS_DEFAULT;
    const state = query.state ?? 'open';
    const outlets = scope.reportable;
    const links = await hqOutletLinks(this.prisma, scope, outlets);
    const ctx: HqTransferOutletCtx[] = outlets.map((o) => ({
      ...HqOversightService.outletDto(o, links),
      timeZone: o.timeZone,
      visibleFrom: o.visibleFrom,
      since: addDaysInTz(startOfDayInTz(now, o.timeZone), 1 - days, o.timeZone),
    }));
    const base = {
      asOf: now.toISOString(),
      money,
      days,
      state,
      coverage: scope.coverage,
      notCovered,
    };
    if (!ctx.length) {
      const empty = aggregateHqTransfers({
        rows: [],
        outlets: [],
        parties: new Map(),
        money,
        now,
        state,
        limit: 0,
        offset: 0,
      });
      return { ...base, ...empty };
    }

    const ids = ctx.map((o) => o.businessId);
    const minSince = ctx.reduce(
      (m, o) => (o.since < m ? o.since : m),
      ctx[0].since,
    );
    const rows = await TenantContext.runCrossTenant(() =>
      this.prisma.$queryRaw<HqTransferDbRow[]>(Prisma.sql`
        SELECT t.id, t.business_id, t.to_business_id, t.status, t.document_kind,
               t.challan_number, t.invoice_number, t.created_at, t.dispatched_at,
               t.closed_at, t.value_sent, t.value_received, t.value_short,
               t.value_excess, t.value_damaged,
               COALESCE(l.remaining, 0) AS remaining_value,
               (t.status = 'received'
                 AND (t.value_short + t.value_excess + t.value_damaged > 0
                      OR COALESCE(l.flagged, false))) AS discrepancy,
               COALESCE(l.n, 0)::int AS line_count
          FROM stock_transfers t
          LEFT JOIN LATERAL (
            SELECT COUNT(*)::int AS n,
                   SUM(round(greatest(COALESCE(x.qty_sent_base, 0) - x.qty_received_base - x.qty_damaged_base, 0)
                             * COALESCE(x.unit_cost_base, 0), 2)) AS remaining,
                   bool_or(x.qty_short_base > 0 OR x.qty_excess_base > 0 OR x.qty_damaged_base > 0) AS flagged
              FROM stock_transfer_lines x
             WHERE x.transfer_id = t.id AND x.business_id = t.business_id
          ) l ON true
         WHERE (t.business_id = ANY(${ids}::text[]) OR t.to_business_id = ANY(${ids}::text[]))
           AND (t.status IN (${Prisma.join([...LIVE_TRANSFER])})
                OR (t.status = 'received' AND t.closed_at >= ${minSince}))`),
    );

    // The other party of each transfer: name, kind, currency and clock only.
    const inScope = new Set(ids);
    const others = [
      ...new Set(
        rows
          .flatMap((r) => [r.business_id, r.to_business_id])
          .filter((id) => !inScope.has(id)),
      ),
    ];
    const parties = new Map<string, HqTransferParty>(
      outlets.map((o) => [
        o.businessId,
        {
          name: o.name,
          kind: o.kind,
          currency: o.currency,
          timeZone: o.timeZone,
        },
      ]),
    );
    if (others.length) {
      const found = await TenantContext.runCrossTenant(() =>
        this.prisma.business.findMany({
          where: { id: { in: others } },
          select: {
            id: true,
            name: true,
            businessKind: true,
            currency: true,
            timezone: true,
          },
        }),
      );
      for (const b of found) {
        parties.set(b.id, {
          name: b.name,
          kind: b.businessKind === 'warehouse' ? 'warehouse' : 'store',
          currency: b.currency || 'INR',
          timeZone:
            b.timezone && isValidTimeZone(b.timezone) ? b.timezone : 'UTC',
        });
      }
    }

    const agg = aggregateHqTransfers({
      rows,
      outlets: ctx,
      parties,
      money,
      now,
      state,
      limit: query.limit ?? HQ_TRANSFER_PAGE_DEFAULT,
      offset: query.offset ?? 0,
    });
    return { ...base, ...agg };
  }

  // ── Purchasing ──────────────────────────────────────────────────────

  async purchasing(
    franchiseId: string,
    userId: string,
    query: HqPurchasingQueryDto = {},
    now: Date = new Date(),
  ): Promise<HqPurchasingDto> {
    const { scope, money, notCovered } = await this.scope(
      franchiseId,
      userId,
      query.businessId,
      now,
    );
    const consoleOnly = scope.reportable.filter(
      (o) => o.relation === 'franchisee' && o.hqAccess !== 'manager',
    );
    const outlets = scope.reportable.filter((o) => !consoleOnly.includes(o));
    const base = {
      asOf: now.toISOString(),
      money,
      consoleOnly: consoleOnly.map((o) => ({
        businessId: o.businessId,
        name: o.name,
      })),
      coverage: scope.coverage,
      notCovered,
    };
    if (!outlets.length) {
      return { ...base, outlets: [], currencies: [], centralPos: [] };
    }

    const links = await hqOutletLinks(this.prisma, scope, outlets);
    const ids = outlets.map((o) => o.businessId);
    const today = Prisma.join(
      outlets.map(
        (o) =>
          Prisma.sql`(${o.businessId}::text, ${formatDateOnlyInTz(now, o.timeZone)}::date, ${o.timeZone}::text)`,
      ),
    );
    // UI-4a: a sent or partly received PO past its expected date is late
    // (late wins over the other states, so the parts add up to `open`).
    const late = Prisma.sql`(p.status IN ('sent', 'partially_received')
                             AND coalesce(p.expected_date < s.today, false))`;

    // Several outlets' rows, each statement filtered to the scope's ids.
    const run = limitConcurrency(dbFanoutLimit());
    const [pos, receipts, suppliers, billed, notes, paid, openBills] =
      await TenantContext.runCrossTenant(() =>
        Promise.all([
          run(() =>
            this.prisma.$queryRaw<HqPoRow[]>(Prisma.sql`
            WITH s(id, today, tz) AS (VALUES ${today})
            SELECT p.business_id,
                   COUNT(*) FILTER (WHERE p.status = 'draft')::int AS drafts,
                   COUNT(*) FILTER (WHERE p.status = 'pending_approval')::int AS awaiting,
                   COUNT(*) FILTER (WHERE p.status IN (${Prisma.join([...OPEN_PO])}))::int AS open,
                   COUNT(*) FILTER (WHERE ${late})::int AS overdue,
                   COUNT(*) FILTER (WHERE p.status = 'sent' AND NOT ${late})::int AS sent,
                   COUNT(*) FILTER (WHERE p.status = 'partially_received' AND NOT ${late})::int AS partly,
                   COALESCE(SUM(o.value) FILTER (WHERE p.status IN (${Prisma.join([...OPEN_PO])})), 0) AS open_value,
                   COALESCE(SUM(o.value) FILTER (WHERE p.status = 'pending_approval'), 0) AS awaiting_value,
                   COALESCE(SUM(o.value) FILTER (WHERE p.status = 'sent' AND NOT ${late}), 0) AS sent_value,
                   COALESCE(SUM(o.value) FILTER (WHERE p.status = 'partially_received' AND NOT ${late}), 0) AS partly_value,
                   COALESCE(SUM(o.value) FILTER (WHERE ${late}), 0) AS late_value
              FROM purchase_orders p
              JOIN s ON s.id = p.business_id
              -- Still to receive: each open line's value (incl. its tax;
              -- an old line without one at qty × price) × the share not yet
              -- received. A closed line (done or closed short) owes nothing.
              LEFT JOIN LATERAL (
                SELECT SUM(round(
                         CASE WHEN i.taxable_value + i.cgst_amount + i.sgst_amount + i.igst_amount > 0
                              THEN i.taxable_value + i.cgst_amount + i.sgst_amount + i.igst_amount
                              ELSE i.quantity * i.unit_price END
                         * greatest(i.qty_base - i.received_base, 0) / NULLIF(i.qty_base, 0), 2)) AS value
                  FROM purchase_order_items i
                 WHERE i.business_id = p.business_id AND i.purchase_order_id = p.id
                   AND i.closed_at IS NULL
              ) o ON true
             WHERE p.business_id = ANY(${ids}::text[])
               AND p.status IN ('draft', ${Prisma.join([...OPEN_PO])})
             GROUP BY p.business_id`),
          ),
          // Receipts with goods or charges still to bill (as RX-05 `billable`),
          // and (UI-4a) how many days ago each was received on the outlet's
          // calendar: 0-6 this week, 7-27 one to four weeks, 28+ older.
          run(() =>
            this.prisma.$queryRaw<HqReceiptRow[]>(Prisma.sql`
            WITH s(id, today, tz) AS (VALUES ${today})
            SELECT q.business_id, COUNT(*)::int AS receipts,
                   SUM(q.value) AS value, MIN(q.received_at) AS oldest,
                   COUNT(*) FILTER (WHERE q.age < 7)::int AS week,
                   COUNT(*) FILTER (WHERE q.age >= 7 AND q.age < 28)::int AS month,
                   COUNT(*) FILTER (WHERE q.age >= 28)::int AS older,
                   COALESCE(SUM(q.value) FILTER (WHERE q.age < 7), 0) AS week_value,
                   COALESCE(SUM(q.value) FILTER (WHERE q.age >= 7 AND q.age < 28), 0) AS month_value,
                   COALESCE(SUM(q.value) FILTER (WHERE q.age >= 28), 0) AS older_value
              FROM (
                SELECT r.business_id, r.received_at,
                       COALESCE(u.value, 0)
                         + CASE WHEN r.charges_bill_id IS NULL
                                THEN r.freight_amount + r.other_charges ELSE 0 END AS value,
                       s.today - ((r.received_at AT TIME ZONE 'UTC') AT TIME ZONE s.tz)::date AS age
                  FROM purchase_receipts r
                  JOIN s ON s.id = r.business_id
                  LEFT JOIN LATERAL (
                    SELECT COUNT(*) AS n, SUM(round((l.qty - l.billed_qty) * l.unit_cost, 2)) AS value
                      FROM purchase_receipt_lines l
                     WHERE l.business_id = r.business_id AND l.receipt_id = r.id
                       AND l.qty > l.billed_qty
                  ) u ON true
                 WHERE r.business_id = ANY(${ids}::text[])
                   AND (u.n > 0
                        OR (r.charges_bill_id IS NULL AND r.freight_amount + r.other_charges > 0))
              ) q
             GROUP BY q.business_id`),
          ),
          run(() =>
            this.prisma.$queryRaw<HqSupplierRow[]>(Prisma.sql`
            SELECT business_id, id, opening_balance, opening_paid,
                   opening_balance_on, created_at
              FROM suppliers
             WHERE business_id = ANY(${ids}::text[])`),
          ),
          run(() =>
            this.prisma.$queryRaw<HqSupplierSumRow[]>(Prisma.sql`
            SELECT business_id, supplier_id, sum(total_amount) AS total, 0 AS extra
              FROM purchase_bills
             WHERE business_id = ANY(${ids}::text[]) AND status = 'posted'
             GROUP BY business_id, supplier_id`),
          ),
          run(() =>
            this.prisma.$queryRaw<HqSupplierSumRow[]>(Prisma.sql`
            SELECT business_id, supplier_id, sum(total_amount) AS total,
                   coalesce(sum(total_amount) FILTER (WHERE bill_id IS NULL), 0) AS extra
              FROM purchase_returns
             WHERE business_id = ANY(${ids}::text[])
             GROUP BY business_id, supplier_id`),
          ),
          // A voided payment (RX-07b) is off the books. UI-4a: the advance
          // left on payments made more than 30 days ago (`paid_on` is the
          // outlet's business date).
          run(() =>
            this.prisma.$queryRaw<HqSupplierSumRow[]>(Prisma.sql`
            WITH s(id, today, tz) AS (VALUES ${today})
            SELECT v.business_id, v.supplier_id, sum(v.amount) AS total,
                   sum(v.amount - v.allocated_amount) AS extra,
                   coalesce(sum(v.amount - v.allocated_amount)
                              FILTER (WHERE v.paid_on < s.today - 30), 0) AS old_extra
              FROM vendor_payments v
              JOIN s ON s.id = v.business_id
             WHERE v.business_id = ANY(${ids}::text[]) AND v.voided_at IS NULL
             GROUP BY v.business_id, v.supplier_id`),
          ),
          run(() =>
            this.prisma.$queryRaw<HqOpenBillRow[]>(Prisma.sql`
            SELECT b.business_id, b.supplier_id, b.due_date, b.supplier_invoice_date,
                   b.total_amount, b.paid_amount, coalesce(r.total, 0) AS returned
              FROM purchase_bills b
              LEFT JOIN (
                SELECT business_id, bill_id, sum(total_amount) AS total
                  FROM purchase_returns
                 WHERE business_id = ANY(${ids}::text[]) AND bill_id IS NOT NULL
                 GROUP BY business_id, bill_id
              ) r ON r.business_id = b.business_id AND r.bill_id = b.id
             WHERE b.business_id = ANY(${ids}::text[]) AND b.status = 'posted'
               AND b.total_amount - coalesce(r.total, 0) - b.paid_amount <> 0`),
          ),
        ]),
      );

    const agg = aggregateHqPurchasing({
      outlets: outlets.map((o) => ({
        ...HqOversightService.outletDto(o, links),
        timeZone: o.timeZone,
      })),
      pos,
      receipts,
      suppliers,
      billed,
      notes,
      paid,
      openBills,
      money,
      now,
    });
    const centralPos = await this.centralPos(
      outlets.filter((o) => o.kind === 'warehouse'),
      links,
    );
    return { ...base, ...agg, centralPos };
  }

  /**
   * RX-51: the newest central POs of the warehouses in scope (not
   * cancelled, with an allocation), each branch's figures and the order's
   * allocation state. Only the warehouses' own rows are read (their POs,
   * allocations and the transfers they are the source of); a branch outside
   * the caller's scope is named, as on the warehouse's own document.
   */
  private async centralPos(
    warehouses: readonly HqOutlet[],
    links: ReadonlyMap<string, HqOutletLinkDto>,
  ): Promise<HqCentralPoDto[]> {
    if (!warehouses.length) return [];
    const ids = warehouses.map((o) => o.businessId);
    const heads = await TenantContext.runCrossTenant(() =>
      this.prisma.$queryRaw<HqCentralPoHeadRow[]>(Prisma.sql`
        SELECT p.business_id, p.id, p.order_number, p.status, p.order_date,
               p.expected_date, s.name AS supplier_name,
               COALESCE(i.ordered, 0) AS ordered, COALESCE(i.received, 0) AS received
          FROM purchase_orders p
          LEFT JOIN suppliers s ON s.business_id = p.business_id AND s.id = p.supplier_id
          LEFT JOIN LATERAL (
            SELECT SUM(x.qty_base) AS ordered, SUM(x.received_base) AS received
              FROM purchase_order_items x
             WHERE x.business_id = p.business_id AND x.purchase_order_id = p.id
          ) i ON true
         WHERE p.business_id = ANY(${ids}::text[])
           AND p.status <> 'cancelled'
           AND EXISTS (
             SELECT 1 FROM purchase_order_allocations a
              WHERE a.business_id = p.business_id AND a.purchase_order_id = p.id
           )
         ORDER BY p.order_date DESC, p.number DESC
         LIMIT ${HQ_CENTRAL_PO_LIMIT}`),
    );
    if (!heads.length) return [];
    const poIds = heads.map((h) => h.id);
    const run = limitConcurrency(dbFanoutLimit());
    const [allocs, moves] = await TenantContext.runCrossTenant(() =>
      Promise.all([
        run(() =>
          this.prisma.$queryRaw<HqCentralPoAllocRow[]>(Prisma.sql`
            SELECT a.business_id, a.purchase_order_id, a.to_business_id,
                   SUM(a.qty_base) AS allocated, SUM(a.short_base) AS short,
                   MIN(a.sort_order)::int AS sort_order
              FROM purchase_order_allocations a
             WHERE a.business_id = ANY(${ids}::text[])
               AND a.purchase_order_id = ANY(${poIds}::text[])
             GROUP BY a.business_id, a.purchase_order_id, a.to_business_id`),
        ),
        run(() =>
          this.prisma.$queryRaw<HqCentralPoMoveRow[]>(Prisma.sql`
            SELECT l.business_id, l.purchase_order_id, l.to_business_id,
                   SUM(CASE WHEN t.status = 'cancelled' THEN 0
                            WHEN t.status IN ('in_transit', 'partially_received', 'received')
                              THEN COALESCE(tl.qty_sent_base, 0)
                            ELSE tl.qty_requested_base END) AS on_transfer,
                   SUM(CASE WHEN t.status IN ('in_transit', 'partially_received', 'received')
                              THEN COALESCE(tl.qty_sent_base, 0) ELSE 0 END) AS dispatched,
                   SUM(CASE WHEN t.status = 'cancelled' THEN 0
                            ELSE tl.qty_received_base END) AS received
              FROM purchase_order_transfers l
              JOIN stock_transfers t ON t.id = l.transfer_id AND t.business_id = l.business_id
              JOIN stock_transfer_lines tl ON tl.transfer_id = t.id AND tl.business_id = t.business_id
             WHERE l.business_id = ANY(${ids}::text[])
               AND l.purchase_order_id = ANY(${poIds}::text[])
             GROUP BY l.business_id, l.purchase_order_id, l.to_business_id`),
        ),
      ]),
    );
    const branchIds = [
      ...new Set([
        ...allocs.map((a) => a.to_business_id),
        ...moves.map((r) => r.to_business_id),
      ]),
    ];
    // Names only (the branches named on the warehouse's own documents).
    const named = await TenantContext.runCrossTenant(() =>
      this.prisma.business.findMany({
        where: { id: { in: branchIds } },
        select: { id: true, name: true },
      }),
    );
    return aggregateHqCentralPos({
      heads,
      allocs,
      moves,
      warehouseNames: new Map(warehouses.map((o) => [o.businessId, o.name])),
      branchNames: new Map(named.map((b) => [b.id, b.name])),
      links,
    });
  }
}
