import { randomUUID } from 'crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { AccountingDocType } from '@ocopus/domain';
import { isValidTimeZone } from 'src/lib/common/utils/date.util';
import { CHART_TEMPLATE, type AccountRef } from './chart-of-accounts';
import {
  bookDate,
  dec,
  entryFingerprint,
  reversedLines,
  type DesiredEntry,
  type Dec,
} from './journal-math';
import {
  projectExpense,
  type ExpenseSnapshot,
} from './projections/expense-projection';
import {
  projectOrder,
  type OrderSnapshot,
} from './projections/order-projection';

/**
 * RX-28: turns `accounting_outbox` rows into journal entries.
 *
 * A **unit** is what one projection reads and owns: an order (its invoice,
 * payments, refunds, credit notes and return credit) or an expense. For a
 * unit the projector, in one transaction under a per-unit advisory lock:
 *
 *  1. locks the unit's outbox rows (a writer re-arming one waits for this
 *     commit, then re-arms it: a change made meanwhile is never lost);
 *  2. reads the documents and builds the entries they should have now
 *     (`projectOrder` / `projectExpense`: pure, deterministic);
 *  3. compares them with the unit's live postings (fingerprint: source,
 *     currency, document date, lines), **never editing a posted entry**: a
 *     posting that no longer matches gets a `reversal` entry, a missing one
 *     is posted; a matching one is left alone, so re-projecting is a no-op;
 *  4. marks the rows projected.
 *
 * A closed period (`ledger_period_locks`) never takes a posting: the entry
 * is dated the first open day (its `document_date` keeps the real one, so
 * the comparison stays stable). Each entry balances in code
 * (`buildLines`) and again in the database (deferred constraint trigger).
 *
 * Plain class over any Prisma client, so the cron (`LedgerProjectorService`)
 * and the backfill script share it. Lane A/S document types are not claimed
 * here until RX-29 projects them; their rows simply wait.
 */

/** The doc types this projector handles (RX-28: the sales side + expenses). */
export const PROJECTED_DOC_TYPES = [
  'sales_invoice',
  'sales_payment',
  'refund',
  'credit_note',
  'return_credit',
  'expense',
] as const satisfies readonly AccountingDocType[];

export type LedgerUnit = { kind: 'order' | 'expense'; id: string };
export const unitKey = (u: LedgerUnit) => `${u.kind}:${u.id}`;

export interface UnitResult {
  unitKey: string;
  posted: number;
  reversed: number;
  unchanged: number;
}

interface OutboxRow {
  id: string;
  business_id: string;
  doc_type: string;
  doc_id: string;
  version: number;
}

type Db = PrismaClient | Prisma.TransactionClient;

const dateOf = (key: string) => new Date(`${key}T00:00:00.000Z`);
const keyOf = (d: Date) => d.toISOString().slice(0, 10);

/** A posted entry as read back for the comparison. */
interface PostedEntry {
  id: string;
  sourceType: string;
  sourceId: string;
  currency: string;
  entryDate: Date;
  documentDate: Date;
  narration: string;
  lines: Array<{
    accountId: string;
    debit: Dec;
    credit: Dec;
    partyType: string | null;
    partyId: string | null;
    account: { code: string };
  }>;
}

export class LedgerProjector {
  constructor(private readonly prisma: PrismaClient) {}

  // ── Claim ─────────────────────────────────────────────────────────────

  /**
   * Pending rows of the handled types, oldest first, skipping rows whose
   * unit failed and is backing off (`next_attempt_at`), so a failing unit
   * never holds the head of the queue.
   */
  async pending(limit: number, businessId?: string): Promise<OutboxRow[]> {
    return this.prisma.$queryRaw<OutboxRow[]>(Prisma.sql`
      SELECT id, business_id, doc_type, doc_id, version
      FROM accounting_outbox
      WHERE projected_at IS NULL
        AND doc_type IN (${Prisma.join([...PROJECTED_DOC_TYPES])})
        AND (next_attempt_at IS NULL OR next_attempt_at <= now() AT TIME ZONE 'UTC')
        ${businessId ? Prisma.sql`AND business_id = ${businessId}` : Prisma.empty}
      ORDER BY created_at ASC
      LIMIT ${limit}`);
  }

  /**
   * Group rows into units. A payment, refund or return names its order; a
   * document that no longer exists falls back to the unit its posted
   * entries name (so they get reversed); a document with neither has
   * nothing to project.
   */
  async unitsOf(
    rows: readonly OutboxRow[],
  ): Promise<
    Array<{ businessId: string; unit: LedgerUnit | null; rowIds: string[] }>
  > {
    const byBusiness = new Map<string, OutboxRow[]>();
    for (const r of rows) {
      byBusiness.set(r.business_id, [
        ...(byBusiness.get(r.business_id) ?? []),
        r,
      ]);
    }
    const out = new Map<
      string,
      { businessId: string; unit: LedgerUnit | null; rowIds: string[] }
    >();
    const push = (
      businessId: string,
      unit: LedgerUnit | null,
      rowId: string,
    ) => {
      const k = `${businessId}|${unit ? unitKey(unit) : `none:${rowId}`}`;
      const cur = out.get(k) ?? { businessId, unit, rowIds: [] };
      cur.rowIds.push(rowId);
      out.set(k, cur);
    };
    for (const [businessId, list] of byBusiness) {
      const ids = (t: string[]) =>
        list.filter((r) => t.includes(r.doc_type)).map((r) => r.doc_id);
      const payIds = ids(['sales_payment']);
      const refundIds = ids(['refund', 'credit_note', 'return_credit']);
      const returnIds = ids(['return_credit']);
      const payments: Array<{ id: string; orderId: string }> = payIds.length
        ? await this.prisma.payment.findMany({
            where: { businessId, id: { in: payIds } },
            select: { id: true, orderId: true },
          })
        : [];
      const refunds: Array<{ id: string; payment: { orderId: string } }> =
        refundIds.length
          ? await this.prisma.refund.findMany({
              where: { businessId, id: { in: refundIds } },
              select: { id: true, payment: { select: { orderId: true } } },
            })
          : [];
      const returns: Array<{ id: string; orderId: string }> = returnIds.length
        ? await this.prisma.salesReturn.findMany({
            where: { businessId, id: { in: returnIds } },
            select: { id: true, orderId: true },
          })
        : [];
      const orderOf = new Map<string, string>();
      for (const p of payments) orderOf.set(`sales_payment:${p.id}`, p.orderId);
      for (const r of refunds) {
        for (const t of ['refund', 'credit_note', 'return_credit']) {
          orderOf.set(`${t}:${r.id}`, r.payment.orderId);
        }
      }
      for (const r of returns) orderOf.set(`return_credit:${r.id}`, r.orderId);
      for (const r of list) {
        if (r.doc_type === 'sales_invoice') {
          push(businessId, { kind: 'order', id: r.doc_id }, r.id);
        } else if (r.doc_type === 'expense') {
          push(businessId, { kind: 'expense', id: r.doc_id }, r.id);
        } else {
          const orderId = orderOf.get(`${r.doc_type}:${r.doc_id}`);
          if (orderId) {
            push(businessId, { kind: 'order', id: orderId }, r.id);
          } else {
            const posted = await this.prisma.journalEntry.findFirst({
              where: {
                businessId,
                sourceId: r.doc_id,
                sourceType: {
                  in:
                    r.doc_type === 'sales_payment'
                      ? ['sales_payment']
                      : ['refund', 'credit_note', 'return_credit'],
                },
              },
              select: { unitKey: true },
            });
            const [kind, id] = (posted?.unitKey ?? '').split(':');
            push(
              businessId,
              (kind === 'order' || kind === 'expense') && id
                ? { kind, id }
                : null,
              r.id,
            );
          }
        }
      }
    }
    return [...out.values()];
  }

  // ── Project one unit ──────────────────────────────────────────────────

  /**
   * Project one unit and mark `rowIds` projected, in one transaction.
   * `dryRun` computes the difference and writes nothing.
   */
  async projectUnit(
    businessId: string,
    unit: LedgerUnit | null,
    rowIds: readonly string[],
    opts: { dryRun?: boolean } = {},
  ): Promise<UnitResult> {
    const key = unit ? unitKey(unit) : 'none';
    const run = async (tx: Prisma.TransactionClient): Promise<UnitResult> => {
      const result: UnitResult = {
        unitKey: key,
        posted: 0,
        reversed: 0,
        unchanged: 0,
      };
      let version = 1;
      if (unit) {
        await tx.$queryRaw(
          Prisma.sql`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`ledger:${businessId}:${key}`}, 0))) l`,
        );
      }
      if (unit) {
        // A consistent read of the unit: every money writer locks the
        // order row first (`lockAndReadOrder`), and expense writes update
        // their row; a share lock waits for one in flight and holds off the
        // next until this projection commits, so the order, its payments,
        // refunds and returns (read in several statements) agree.
        if (unit.kind === 'order') {
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 AS locked FROM orders WHERE id = ${unit.id} AND business_id = ${businessId} FOR SHARE`,
          );
        } else {
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 AS locked FROM expenses WHERE id = ${unit.id} AND business_id = ${businessId} FOR SHARE`,
          );
        }
        // Then the outbox rows (writers lock the document first, then the
        // row: the same order, so the two never deadlock).
        if (rowIds.length && !opts.dryRun) {
          const locked = await tx.$queryRaw<
            Array<{ version: number }>
          >(Prisma.sql`
            SELECT version FROM accounting_outbox
            WHERE business_id = ${businessId} AND id IN (${Prisma.join([...rowIds])})
            FOR UPDATE`);
          version = Math.max(1, ...locked.map((r) => r.version));
        }
        const tz = await this.timeZoneOf(tx, businessId);
        const desired = await this.desiredFor(tx, businessId, unit, tz);
        const posted = await this.postedFor(tx, businessId, key);
        const keep = new Map<string, number>();
        for (const d of desired) {
          const f = entryFingerprint(d);
          keep.set(f, (keep.get(f) ?? 0) + 1);
        }
        const toReverse: PostedEntry[] = [];
        const live = new Map<string, number>();
        for (const p of posted) {
          const f = entryFingerprint({
            sourceType: p.sourceType,
            sourceId: p.sourceId,
            currency: p.currency,
            documentDate: keyOf(p.documentDate),
            lines: p.lines,
          });
          const left = keep.get(f) ?? 0;
          if (left > 0) {
            keep.set(f, left - 1);
            live.set(f, (live.get(f) ?? 0) + 1);
            result.unchanged += 1;
          } else {
            toReverse.push(p);
          }
        }
        const toPost: DesiredEntry[] = [];
        for (const d of desired) {
          const f = entryFingerprint(d);
          const already = live.get(f) ?? 0;
          if (already > 0) {
            live.set(f, already - 1);
          } else {
            toPost.push(d);
          }
        }
        result.reversed = toReverse.length;
        result.posted = toPost.length;
        if (!opts.dryRun && (toReverse.length || toPost.length)) {
          const lockedThrough = await this.lockedThrough(tx, businessId);
          for (const p of toReverse) {
            await this.writeReversal(
              tx,
              businessId,
              key,
              version,
              p,
              lockedThrough,
            );
          }
          if (toPost.length) {
            const accounts = await this.ensureAccounts(
              tx,
              businessId,
              toPost.flatMap((d) => d.lines.map((l) => l.account)),
            );
            for (const d of toPost) {
              await this.writePosting(
                tx,
                businessId,
                key,
                version,
                d,
                accounts,
                lockedThrough,
              );
            }
          }
        }
      }
      if (rowIds.length && !opts.dryRun) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE accounting_outbox
          SET projected_at = now() AT TIME ZONE 'UTC', next_attempt_at = NULL, last_error = NULL
          WHERE business_id = ${businessId} AND id IN (${Prisma.join([...rowIds])})`);
      }
      return result;
    };
    return this.prisma.$transaction(run, { maxWait: 10_000, timeout: 30_000 });
  }

  /**
   * A unit failed: its rows wait 1, 2, 4 … minutes (at most an hour) before
   * the next try, persisted so a restart or another instance keeps it.
   * Records the error class and a short message (no document data).
   */
  async recordFailure(
    businessId: string,
    rowIds: readonly string[],
    err: unknown,
  ): Promise<void> {
    if (!rowIds.length) return;
    const message = `${err instanceof Error ? err.name : 'Error'}: ${
      err instanceof Error ? err.message : 'unknown'
    }`.slice(0, 300);
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE accounting_outbox
      SET attempts = attempts + 1,
          next_attempt_at = (now() AT TIME ZONE 'UTC')
            + make_interval(mins => LEAST(60, power(2, LEAST(attempts, 6))::int)),
          last_error = ${message}
      WHERE business_id = ${businessId} AND id IN (${Prisma.join([...rowIds])})
        AND projected_at IS NULL`);
  }

  // ── Reads ─────────────────────────────────────────────────────────────

  private async timeZoneOf(tx: Db, businessId: string): Promise<string> {
    const b = await tx.business.findUnique({
      where: { id: businessId },
      select: { timezone: true },
    });
    return b?.timezone && isValidTimeZone(b.timezone) ? b.timezone : 'UTC';
  }

  private async lockedThrough(
    tx: Db,
    businessId: string,
  ): Promise<string | null> {
    const lock = await tx.ledgerPeriodLock.findUnique({
      where: { businessId },
      select: { lockedThrough: true },
    });
    return lock ? keyOf(lock.lockedThrough) : null;
  }

  /** The entries the unit's documents should have now. */
  async desiredFor(
    tx: Db,
    businessId: string,
    unit: LedgerUnit,
    timeZone: string,
  ): Promise<DesiredEntry[]> {
    if (unit.kind === 'expense') {
      const e = await tx.expense.findFirst({
        where: { id: unit.id, businessId },
        select: {
          id: true,
          categoryId: true,
          category: { select: { name: true } },
          title: true,
          amount: true,
          taxAmount: true,
          currency: true,
          expenseDate: true,
          paymentMethod: true,
          status: true,
        },
      });
      const b = e
        ? await tx.business.findUnique({
            where: { id: businessId },
            select: { settings: true },
          })
        : null;
      const taxSettings = (
        (b?.settings ?? {}) as { tax?: { enabled?: unknown; regime?: unknown } }
      ).tax;
      const snap: ExpenseSnapshot | null = e
        ? {
            ...e,
            categoryName: e.category?.name ?? null,
            gstRegistered:
              taxSettings?.enabled === true &&
              taxSettings?.regime === 'gst_india',
          }
        : null;
      return projectExpense(snap);
    }
    const o = await tx.order.findFirst({
      where: { id: unit.id, businessId },
      select: {
        id: true,
        orderNumber: true,
        invoiceNumber: true,
        currency: true,
        customerId: true,
        deletedAt: true,
        invoicedAt: true,
        suppliedAt: true,
        createdAt: true,
        paymentStatus: true,
        taxRegime: true,
        pricing: true,
        channel: true,
        payments: {
          where: { businessId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            paymentNumber: true,
            amount: true,
            tipAmount: true,
            receipt: true,
            method: true,
            status: true,
            verification: true,
            deletedAt: true,
            createdAt: true,
            clientCapturedAt: true,
            currency: true,
            refundRecords: {
              where: { businessId },
              orderBy: [{ refundedAt: 'asc' }, { id: 'asc' }],
              select: {
                id: true,
                amount: true,
                method: true,
                status: true,
                refundedAt: true,
                creditNoteAmount: true,
                creditNoteNumber: true,
                creditNoteTaxable: true,
                creditNoteTax: true,
              },
            },
          },
        },
        salesReturns: {
          where: { businessId },
          select: {
            id: true,
            refundIds: true,
            lines: {
              where: { businessId },
              select: { taxRate: true, taxableValue: true, taxValue: true },
            },
          },
        },
      },
    });
    if (!o) return [];
    const snap: OrderSnapshot = { ...o, returns: o.salesReturns };
    return projectOrder(snap, timeZone);
  }

  /** The unit's live postings (not reversed), with their lines. */
  private async postedFor(
    tx: Db,
    businessId: string,
    key: string,
  ): Promise<PostedEntry[]> {
    const rows = await tx.journalEntry.findMany({
      where: {
        businessId,
        unitKey: key,
        kind: 'posting',
        reversal: { is: null },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        sourceType: true,
        sourceId: true,
        currency: true,
        entryDate: true,
        documentDate: true,
        narration: true,
        lines: {
          where: { businessId },
          orderBy: { lineNo: 'asc' },
          select: {
            accountId: true,
            debit: true,
            credit: true,
            partyType: true,
            partyId: true,
            account: { select: { code: true } },
          },
        },
      },
    });
    return rows.map((r) => ({
      ...r,
      lines: r.lines.map((l) => ({
        ...l,
        debit: dec(l.debit),
        credit: dec(l.credit),
      })),
    }));
  }

  // ── Writes ────────────────────────────────────────────────────────────

  /**
   * The business's account ids by code: seeds the template the first time
   * (no accounts yet), then adds any dynamic head on first use.
   */
  async ensureAccounts(
    tx: Db,
    businessId: string,
    needed: readonly AccountRef[],
  ): Promise<Map<string, string>> {
    const want = new Map<string, AccountRef>();
    for (const a of needed) want.set(a.code, a);
    const found = await tx.ledgerAccount.findMany({
      where: { businessId, code: { in: [...want.keys()] } },
      select: { id: true, code: true },
    });
    const ids = new Map(found.map((a) => [a.code, a.id]));
    const missing = [...want.values()].filter((a) => !ids.has(a.code));
    if (missing.length || ids.size === 0) {
      const seeded = await tx.ledgerAccount.count({ where: { businessId } });
      const rows = [...(seeded === 0 ? CHART_TEMPLATE : []), ...missing];
      if (rows.length) {
        await tx.ledgerAccount.createMany({
          data: rows.map((a) => ({
            businessId,
            code: a.code,
            name: a.name,
            type: a.type,
            group: a.group,
          })),
          skipDuplicates: true,
        });
      }
      if (missing.length) {
        const more = await tx.ledgerAccount.findMany({
          where: { businessId, code: { in: missing.map((a) => a.code) } },
          select: { id: true, code: true },
        });
        for (const a of more) ids.set(a.code, a.id);
      }
    }
    return ids;
  }

  private async writePosting(
    tx: Prisma.TransactionClient,
    businessId: string,
    key: string,
    version: number,
    d: DesiredEntry,
    accounts: Map<string, string>,
    lockedThrough: string | null,
  ): Promise<void> {
    await tx.journalEntry.create({
      data: {
        id: randomUUID(),
        businessId,
        currency: d.currency,
        entryDate: dateOf(bookDate(d.documentDate, lockedThrough)),
        documentDate: dateOf(d.documentDate),
        kind: 'posting',
        sourceType: d.sourceType,
        sourceId: d.sourceId,
        sourceVersion: version,
        unitKey: key,
        narration: d.narration.slice(0, 300),
        lines: {
          createMany: {
            data: d.lines.map((l, i) => {
              const accountId = accounts.get(l.account.code);
              if (!accountId)
                throw new Error(`No ledger head ${l.account.code}`);
              return {
                businessId,
                accountId,
                lineNo: i + 1,
                debit: l.debit,
                credit: l.credit,
                partyType: l.partyType ?? null,
                partyId: l.partyId ?? null,
              };
            }),
          },
        },
      },
    });
  }

  private async writeReversal(
    tx: Prisma.TransactionClient,
    businessId: string,
    key: string,
    version: number,
    p: PostedEntry,
    lockedThrough: string | null,
  ): Promise<void> {
    await tx.journalEntry.create({
      data: {
        id: randomUUID(),
        businessId,
        currency: p.currency,
        // The reversal sits beside the posting while its period is open;
        // in a closed period it lands on the first open day.
        entryDate: dateOf(bookDate(keyOf(p.entryDate), lockedThrough)),
        documentDate: p.documentDate,
        kind: 'reversal',
        sourceType: p.sourceType as AccountingDocType,
        sourceId: p.sourceId,
        sourceVersion: version,
        unitKey: key,
        narration: `Reversal: ${p.narration}`.slice(0, 300),
        reversesEntryId: p.id,
        lines: {
          createMany: {
            data: reversedLines(p.lines).map((l, i) => ({
              businessId,
              accountId: l.accountId,
              lineNo: i + 1,
              debit: l.debit,
              credit: l.credit,
              partyType: l.partyType,
              partyId: l.partyId,
            })),
          },
        },
      },
    });
  }

  // ── Batch drivers ─────────────────────────────────────────────────────

  /** Claim and project up to `limit` pending rows; a failure backs off (`recordFailure`). */
  async drain(
    limit: number,
    opts: {
      businessId?: string;
      onError?: (unit: string, err: unknown) => void;
    } = {},
  ): Promise<{
    units: number;
    posted: number;
    reversed: number;
    failed: number;
  }> {
    const rows = await this.pending(limit, opts.businessId);
    const units = await this.unitsOf(rows);
    const t = { units: 0, posted: 0, reversed: 0, failed: 0 };
    for (const u of units) {
      const k = `${u.businessId}|${u.unit ? unitKey(u.unit) : 'none'}`;
      try {
        const r = await this.projectUnit(u.businessId, u.unit, u.rowIds);
        t.units += 1;
        t.posted += r.posted;
        t.reversed += r.reversed;
      } catch (err) {
        t.failed += 1;
        await this.recordFailure(u.businessId, u.rowIds, err).catch(
          () => undefined,
        );
        opts.onError?.(k, err);
      }
    }
    return t;
  }

  /**
   * Every unit a business has documents for (orders with an invoice or a
   * payment, expenses), for the backfill / rebuild. Keyset-paged.
   */
  async *unitsForBusiness(
    businessId: string,
    page = 500,
  ): AsyncGenerator<LedgerUnit> {
    let after = '';
    for (;;) {
      const orders = await this.prisma.$queryRaw<
        Array<{ id: string }>
      >(Prisma.sql`
        SELECT o.id FROM orders o
        WHERE o.business_id = ${businessId} AND o.id > ${after}
          AND (o.invoiced_at IS NOT NULL OR o.supplied_at IS NOT NULL
               OR o.invoice_number IS NOT NULL
               OR EXISTS (SELECT 1 FROM payments p WHERE p.business_id = o.business_id AND p.order_id = o.id)
               OR EXISTS (SELECT 1 FROM journal_entries j WHERE j.business_id = o.business_id AND j.unit_key = 'order:' || o.id))
        ORDER BY o.id LIMIT ${page}`);
      for (const o of orders) yield { kind: 'order', id: o.id };
      if (orders.length < page) break;
      after = orders[orders.length - 1].id;
    }
    after = '';
    for (;;) {
      const expenses = await this.prisma.$queryRaw<
        Array<{ id: string }>
      >(Prisma.sql`
        SELECT e.id FROM expenses e
        WHERE e.business_id = ${businessId} AND e.id > ${after}
        ORDER BY e.id LIMIT ${page}`);
      for (const e of expenses) yield { kind: 'expense', id: e.id };
      if (expenses.length < page) break;
      after = expenses[expenses.length - 1].id;
    }
    // A deleted expense's postings: re-projected, so they get reversed.
    const orphans = await this.prisma.$queryRaw<
      Array<{ unit_key: string }>
    >(Prisma.sql`
      SELECT DISTINCT j.unit_key FROM journal_entries j
      WHERE j.business_id = ${businessId} AND j.unit_key LIKE 'expense:%'
        AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.business_id = j.business_id
                        AND 'expense:' || e.id = j.unit_key)`);
    for (const o of orphans)
      yield { kind: 'expense', id: o.unit_key.slice('expense:'.length) };
  }

  /**
   * Re-project every unit of a business (the backfill, and the rebuild
   * after a projection fix: posted entries are never deleted, differences
   * are reversed and re-posted). Dry run by default.
   */
  async rebuildBusiness(
    businessId: string,
    opts: { apply?: boolean } = {},
  ): Promise<{
    units: number;
    posted: number;
    reversed: number;
    unchanged: number;
  }> {
    const t = { units: 0, posted: 0, reversed: 0, unchanged: 0 };
    for await (const unit of this.unitsForBusiness(businessId)) {
      const r = await this.projectUnit(businessId, unit, [], {
        dryRun: !opts.apply,
      });
      t.units += 1;
      t.posted += r.posted;
      t.reversed += r.reversed;
      t.unchanged += r.unchanged;
    }
    return t;
  }
}
