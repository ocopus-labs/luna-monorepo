import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { redactFreeText } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { dec, shiftDateKey } from './journal-math';
import {
  accountBalanceAsOf,
  booksBusiness,
  pendingPostings,
  stockLedgerValueAsOf,
  type BooksBusiness,
} from './books-figures';
import { LedgerProjector, parseUnitKey } from './ledger-projector';
import type {
  PeriodCloseCheckDto,
  PeriodCloseChecklistDto,
  PeriodCloseListResponseDto,
} from './dto/books-rx45.dto';

/** Units re-projected (dry run) by the "ledger rebuild verified" check, at most. */
export const CLOSE_REBUILD_UNIT_CAP = 300;
/** Closes listed, newest first. */
export const PERIOD_CLOSE_LIST_MAX = 36;

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;
const keyOf = (d: Date) => d.toISOString().slice(0, 10);
const dateOf = (k: string) => new Date(`${k}T00:00:00.000Z`);

/** Last day of `YYYY-MM`. */
export function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return keyOf(new Date(Date.UTC(y, m, 0)));
}
export const monthOf = (dateKey: string) => dateKey.slice(0, 7);
export function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}
/** Every `YYYY-MM` from `from` through `to` (both included; at most 24). */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to && out.length < 24; m = nextMonth(m)) out.push(m);
  return out;
}

/**
 * The month a close would cover next: the month after the lock's (or the
 * lock's own when it stops mid-month), else last month.
 */
export function defaultCloseMonth(
  lockedThrough: string | null,
  today: string,
): string {
  if (!lockedThrough) return monthOf(shiftDateKey(`${monthOf(today)}-01`, -1));
  return lockedThrough === monthEnd(monthOf(lockedThrough))
    ? nextMonth(monthOf(lockedThrough))
    : monthOf(lockedThrough);
}

export interface CloseActor {
  userId: string;
  ipAddress?: string;
  userAgent?: string;
}

/**
 * RX-45 — month close with a hard lock (Finance › Books › Close period).
 *
 * Closing month M closes the books through its last day: the lock moves
 * there (`ledger_period_locks`), a `ledger_period_closes` row keeps the
 * checklist as it stood, and from then on
 *
 * - back-office documents dated in it are refused (`PERIOD_CLOSED`,
 *   `assertBooksOpen`),
 * - till sales, payments and returns (and anything else the projector
 *   books) post on the first open day instead (RX-28 `bookDate`), never
 *   failing at the till,
 * - the journal trigger refuses any entry dated in it,
 * - the lock can't move back except through `reopen` (a trigger refuses it).
 *
 * The checklist (`checklist`): no document waiting or failing to post; the
 * ledger rebuild verified (the trial balance balances in each currency
 * through the day, Stock in hand = the stock ledger at WAC, and a dry-run
 * re-projection of the period's documents finds nothing to post or
 * reverse); and, for a GST-registered business, GSTR-1 and GSTR-3B
 * generated in Luna for each month covered (a warning the closer may
 * confirm: the CA may file from Tally).
 *
 * Who: closing = the owner side and the accountant (`LEDGER_CLOSERS`);
 * reopening = the owner side only, with a reason (audited). Default per the
 * plan; the accountant can't reopen what they closed.
 */
@Injectable()
export class PeriodCloseService {
  constructor(private readonly prisma: PrismaService) {}

  async checklist(
    businessId: string,
    month?: string,
  ): Promise<PeriodCloseChecklistDto> {
    const biz = await this.biz(businessId);
    await new LedgerProjector(this.prisma)
      .drain(200, { businessId })
      .catch(() => undefined);
    return this.evaluate(biz, month);
  }

  async list(businessId: string): Promise<PeriodCloseListResponseDto> {
    const [lock, rows] = await Promise.all([
      this.prisma.ledgerPeriodLock.findUnique({
        where: { businessId },
        select: { lockedThrough: true },
      }),
      this.prisma.ledgerPeriodClose.findMany({
        where: { businessId },
        orderBy: { closedAt: 'desc' },
        take: PERIOD_CLOSE_LIST_MAX,
      }),
    ]);
    const userIds = [
      ...new Set(
        rows.flatMap((r) => [r.closedBy, r.reopenedBy].filter(Boolean)),
      ),
    ] as string[];
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true },
        })
      : [];
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    return {
      lockedThrough: lock ? keyOf(lock.lockedThrough) : null,
      closes: rows.map((r) => ({
        id: r.id,
        month: r.month,
        closedThrough: keyOf(r.closedThrough),
        status: r.status === 'reopened' ? 'reopened' : 'closed',
        closedAt: r.closedAt.toISOString(),
        closedByName: nameOf.get(r.closedBy) ?? null,
        reopenedAt: r.reopenedAt?.toISOString() ?? null,
        reopenedByName: r.reopenedBy
          ? (nameOf.get(r.reopenedBy) ?? null)
          : null,
        reopenReason: r.reopenReason,
        gstConfirmed:
          !!r.checklist &&
          typeof r.checklist === 'object' &&
          (r.checklist as Record<string, unknown>).gstConfirmed === true,
      })),
    };
  }

  /** Close the books through the end of `month` (owner side / accountant). */
  async close(
    businessId: string,
    dto: { month: string; confirmGstMissing?: boolean },
    actor: CloseActor,
  ): Promise<PeriodCloseChecklistDto> {
    const biz = await this.biz(businessId);
    await new LedgerProjector(this.prisma)
      .drain(200, { businessId })
      .catch(() => undefined);
    const list = await this.evaluate(biz, dto.month);
    if (!list.closable) {
      throw new BadRequestException({
        code: 'PERIOD_CLOSE_INVALID',
        message: 'Pick a month that has ended and isn’t closed yet.',
        details: {
          month: dto.month,
          lockedThrough: list.lockedThrough,
          reason: list.through >= biz.today ? 'not_ended' : 'closed',
        },
      });
    }
    const blocking = list.checks
      .filter(
        (c) =>
          c.status === 'blocked' ||
          (c.status === 'warning' && !dto.confirmGstMissing),
      )
      .map((c) => c.key);
    if (blocking.length) {
      throw new ConflictException({
        code: 'PERIOD_CLOSE_BLOCKED',
        message: 'The month can’t be closed yet. Check the list.',
        details: { month: dto.month, blocking },
      });
    }
    const gstConfirmed = list.checks.some(
      (c) => c.key === 'gst_returns' && c.status === 'warning',
    );
    await this.prisma.$transaction(async (tx) => {
      // One close at a time per business; then the lock as it is now.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ledger-close:${businessId}`}))`;
      const before = await tx.ledgerPeriodLock.findUnique({
        where: { businessId },
        select: { lockedThrough: true },
      });
      const previous = before ? keyOf(before.lockedThrough) : null;
      // Writes that checked the lock before ours committed have committed
      // now (they hold the shared side): anything they queued still blocks.
      const late = await pendingPostings(tx, businessId);
      if (late.pending + late.failing > 0) {
        throw new ConflictException({
          code: 'PERIOD_CLOSE_BLOCKED',
          message: 'Documents arrived while closing. Try again in a minute.',
          details: { month: dto.month, blocking: ['outbox'] },
        });
      }
      if (previous && previous >= list.through) {
        throw new BadRequestException({
          code: 'PERIOD_CLOSE_INVALID',
          message: 'That month is already closed.',
          details: {
            month: dto.month,
            lockedThrough: previous,
            reason: 'closed',
          },
        });
      }
      await tx.ledgerPeriodLock.upsert({
        where: { businessId },
        create: {
          businessId,
          lockedThrough: dateOf(list.through),
          lockedBy: actor.userId,
        },
        update: { lockedThrough: dateOf(list.through), lockedBy: actor.userId },
      });
      await tx.ledgerPeriodClose.create({
        data: {
          businessId,
          month: dto.month,
          closedThrough: dateOf(list.through),
          checklist: {
            from: list.from,
            through: list.through,
            gstConfirmed,
            checks: list.checks.map((c) => ({ ...c })),
          },
          closedBy: actor.userId,
        },
      });
      const audit = (action: string, details: Prisma.InputJsonValue) =>
        tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action,
            resource: 'ledger',
            resourceId: businessId,
            details,
            ipAddress: actor.ipAddress,
            userAgent: actor.userAgent,
          },
        });
      await audit('ledger.period_locked', {
        lockedThrough: list.through,
        previous,
      });
      await audit('ledger.period_closed', {
        month: dto.month,
        closedThrough: list.through,
        gstConfirmed,
      });
    });
    return this.evaluate(biz, dto.month);
  }

  /**
   * Reopen `month` (and every later closed month): owner side only, with a
   * reason. The lock moves back to the day before the month; the close rows
   * are marked reopened; both steps are audited with the reason (scrubbed of
   * contact details).
   */
  async reopen(
    businessId: string,
    dto: { month: string; reason: string },
    actor: CloseActor,
  ): Promise<PeriodCloseListResponseDto> {
    const reason = redactFreeText(dto.reason.trim()).slice(0, 500);
    const start = `${dto.month}-01`;
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ledger-close:${businessId}`}))`;
      const lock = await tx.ledgerPeriodLock.findUnique({
        where: { businessId },
        select: { lockedThrough: true },
      });
      const lockedThrough = lock ? keyOf(lock.lockedThrough) : null;
      if (
        !MONTH_KEY.test(dto.month) ||
        reason.length < 10 ||
        !lockedThrough ||
        start > lockedThrough
      ) {
        throw new BadRequestException({
          code: 'PERIOD_REOPEN_INVALID',
          message:
            'Pick a closed month and give a reason of at least 10 characters.',
          details: {
            month: dto.month,
            lockedThrough,
            reason: reason.length < 10 ? 'reason' : 'not_closed',
          },
        });
      }
      const target = shiftDateKey(start, -1);
      // The one path allowed to move the lock back (the trigger checks it).
      await tx.$queryRaw`SELECT set_config('luna.ledger_reopen', 'on', true) AS on`;
      await tx.ledgerPeriodLock.update({
        where: { businessId },
        data: { lockedThrough: dateOf(target), lockedBy: actor.userId },
      });
      const now = new Date();
      await tx.ledgerPeriodClose.updateMany({
        where: { businessId, status: 'closed', month: { gte: dto.month } },
        data: {
          status: 'reopened',
          reopenedAt: now,
          reopenedBy: actor.userId,
          reopenReason: reason,
        },
      });
      const audit = (action: string, details: Prisma.InputJsonValue) =>
        tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action,
            resource: 'ledger',
            resourceId: businessId,
            details,
            ipAddress: actor.ipAddress,
            userAgent: actor.userAgent,
          },
        });
      await audit('ledger.period_locked', {
        lockedThrough: target,
        previous: lockedThrough,
      });
      await audit('ledger.period_reopened', {
        month: dto.month,
        lockedThrough: target,
        previous: lockedThrough,
        reason,
      });
    });
    return this.list(businessId);
  }

  // ── Checklist ─────────────────────────────────────────────────────────

  private async biz(businessId: string): Promise<BooksBusiness> {
    const biz = await booksBusiness(this.prisma, businessId);
    if (!biz) throw new NotFoundException('Business not found');
    return biz;
  }

  private async evaluate(
    biz: BooksBusiness,
    requested?: string,
  ): Promise<PeriodCloseChecklistDto> {
    const businessId = biz.businessId;
    const lock = await this.prisma.ledgerPeriodLock.findUnique({
      where: { businessId },
      select: { lockedThrough: true },
    });
    const lockedThrough = lock ? keyOf(lock.lockedThrough) : null;
    const month =
      requested && MONTH_KEY.test(requested)
        ? requested
        : defaultCloseMonth(lockedThrough, biz.today);
    const through = monthEnd(month);
    // A first close covers every day before it: from the first entry.
    const first = lockedThrough
      ? null
      : await this.prisma.journalEntry.findFirst({
          where: { businessId },
          orderBy: { entryDate: 'asc' },
          select: { entryDate: true },
        });
    const firstDay = first ? keyOf(first.entryDate) : `${month}-01`;
    const from = lockedThrough
      ? shiftDateKey(lockedThrough, 1)
      : firstDay < `${month}-01`
        ? firstDay
        : `${month}-01`;
    const closable =
      through < biz.today && (!lockedThrough || through > lockedThrough);
    const [outbox, rebuild, gst] = await Promise.all([
      this.outboxCheck(businessId),
      this.rebuildCheck(biz, from, through),
      this.gstCheck(biz, monthsBetween(monthOf(from), month)),
    ]);
    const checks = [outbox, rebuild, gst];
    return {
      month,
      from,
      through,
      lockedThrough,
      checks,
      canClose: closable && !checks.some((c) => c.status === 'blocked'),
      closable,
    };
  }

  private async outboxCheck(businessId: string): Promise<PeriodCloseCheckDto> {
    const p = await pendingPostings(this.prisma, businessId);
    const count = p.pending + p.failing;
    return { key: 'outbox', status: count ? 'blocked' : 'ok', count };
  }

  private async rebuildCheck(
    biz: BooksBusiness,
    from: string,
    through: string,
  ): Promise<PeriodCloseCheckDto> {
    const businessId = biz.businessId;
    const tb = await this.prisma.$queryRaw<
      Array<{ currency: string; debit: unknown; credit: unknown }>
    >(Prisma.sql`
      SELECT e.currency, SUM(l.debit) AS debit, SUM(l.credit) AS credit
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id AND e.business_id = ${businessId}
       WHERE l.business_id = ${businessId} AND e.entry_date <= ${through}::date
       GROUP BY e.currency`);
    const unbalanced = tb
      .filter((r) => !dec(r.debit).equals(dec(r.credit)))
      .map((r) => r.currency);
    const [books, ledger] = await Promise.all([
      accountBalanceAsOf(
        this.prisma,
        businessId,
        'inventory',
        biz.currency,
        through,
      ),
      stockLedgerValueAsOf(this.prisma, businessId, through, biz.timeZone),
    ]);
    const stockDifference = books.minus(ledger).toNumber();
    // Re-project (dry run) the units with entries in the period: a
    // difference means the books aren't what the documents say.
    const units = await this.prisma.$queryRaw<Array<{ unit_key: string }>>(
      Prisma.sql`
        SELECT unit_key FROM journal_entries
         WHERE business_id = ${businessId}
           AND entry_date BETWEEN ${from}::date AND ${through}::date
         GROUP BY unit_key
         ORDER BY max(created_at) DESC
         LIMIT ${CLOSE_REBUILD_UNIT_CAP}`,
    );
    const projector = new LedgerProjector(this.prisma);
    let count = 0;
    for (const u of units) {
      const unit = parseUnitKey(u.unit_key);
      if (!unit) continue;
      const r = await projector.projectUnit(businessId, unit, [], {
        dryRun: true,
      });
      count += r.posted + r.reversed;
    }
    const ok = !unbalanced.length && stockDifference === 0 && count === 0;
    return {
      key: 'rebuild',
      status: ok ? 'ok' : 'blocked',
      count,
      unbalanced,
      stockDifference,
    };
  }

  /**
   * GSTR-1 and GSTR-3B generated in Luna for each month covered (their
   * export writes an audit row per outlet with the month's first day).
   */
  private async gstCheck(
    biz: BooksBusiness,
    months: string[],
  ): Promise<PeriodCloseCheckDto> {
    const b = await this.prisma.business.findUnique({
      where: { id: biz.businessId },
      select: { settings: true },
    });
    const tax = ((b?.settings as Record<string, unknown> | null)?.tax ??
      {}) as Record<string, unknown>;
    const registered =
      tax.enabled === true &&
      tax.regime === 'gst_india' &&
      typeof tax.registrationNumber === 'string' &&
      tax.registrationNumber.trim().length > 0;
    if (!registered || !months.length) {
      return { key: 'gst_returns', status: 'not_applicable', count: 0 };
    }
    const rows = await this.prisma.$queryRaw<
      Array<{ action: string; from: string | null }>
    >(Prisma.sql`
      SELECT DISTINCT action, details->>'from' AS "from"
        FROM audit_logs
       WHERE business_id = ${biz.businessId}
         AND action IN ('finance.gstr1.export', 'finance.gstr3b.export')
         AND details->>'from' IN (${Prisma.join(months.map((m) => `${m}-01`))})`);
    const have = new Set(
      rows.map(
        (r) =>
          `${(r.from ?? '').slice(0, 7)}:${r.action === 'finance.gstr1.export' ? 'gstr1' : 'gstr3b'}`,
      ),
    );
    const missing = months.flatMap((m) =>
      ['gstr1', 'gstr3b'].map((k) => `${m}:${k}`).filter((k) => !have.has(k)),
    );
    return {
      key: 'gst_returns',
      status: missing.length ? 'warning' : 'ok',
      count: missing.length,
      missing,
    };
  }
}
