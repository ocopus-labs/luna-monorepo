import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  denominationsFor,
  drawerNoteRequired,
  drawerVarianceNoteThreshold,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { isUniqueViolation } from 'src/lib/common';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import { OpenDrawerDto, CloseDrawerDto, NoSaleDto } from './dto';
import type {
  CurrentDrawerResponseDto,
  DrawerHistoryResponseDto,
  DrawerDeviceWarningDto,
  DrawerSessionDetailDto,
  DrawerSessionDto,
  DrawerSessionResponseDto,
  DrawerUserDto,
  NoSaleResponseDto,
} from './dto';
import type {
  CashTransaction,
  DrawerWarning,
} from './interfaces/cash-drawer.interface';
import {
  drawerMovements,
  drawerTotals,
  fromMinor,
  movementActorIds,
  toMinor,
} from './cash-drawer.totals';

const USER_SELECT = { select: { id: true, name: true } } as const;

/** The open session for a business, row-locked until the transaction ends. */
const LOCK_OPEN_SESSION_SQL = `SELECT "id" FROM "cash_drawer_sessions" WHERE "restaurant_id" = $1 AND "status" = 'open' ORDER BY "opened_at" DESC LIMIT 1 FOR UPDATE`;
/** OFF-06: one session by id (a closed one receiving late cash), tenant-scoped. */
const LOCK_SESSION_BY_ID_SQL = `SELECT "id" FROM "cash_drawer_sessions" WHERE "id" = $1 AND "restaurant_id" = $2 FOR UPDATE`;

type SessionRow = Prisma.CashDrawerSessionGetPayload<{
  include: { openedBy: typeof USER_SELECT; closedBy: typeof USER_SELECT };
}>;

type DrawerTx = Pick<
  Prisma.TransactionClient,
  'cashDrawerSession' | '$queryRawUnsafe'
>;

const user = (u: { id: string; name: string | null } | null | undefined) =>
  u ? ({ id: u.id, name: u.name ?? null } satisfies DrawerUserDto) : null;

const decimalOrNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : fromMinor(toMinor(value));

@Injectable()
export class CashDrawerService {
  private readonly logger = new Logger(CashDrawerService.name);

  constructor(private readonly prisma: PrismaService) {}

  private static alreadyOpen(sessionId?: string | null): ConflictException {
    return new ConflictException({
      code: 'DRAWER_ALREADY_OPEN',
      message:
        'The cash drawer is already open. Close it before opening a new one.',
      ...(sessionId && { details: { sessionId } }),
    });
  }

  private static notOpen(): ConflictException {
    return new ConflictException({
      code: 'DRAWER_NOT_OPEN',
      message:
        'This drawer is no longer open. Someone else may have closed it.',
    });
  }

  /** QA P2-7: MANAGER+ may close a drawer someone else opened. */
  static canCloseOthers(role: string | null | undefined): boolean {
    return getRoleRank(role ?? '') >= getRoleRank(USER_ROLES.MANAGER);
  }

  private static countMismatch(message: string): BadRequestException {
    return new BadRequestException({ code: 'DRAWER_COUNT_MISMATCH', message });
  }

  private async currencyOf(restaurantId: string): Promise<string> {
    const row = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { currency: true },
    });
    return row?.currency || 'INR';
  }

  private async actorNames(ids: string[]): Promise<Map<string, string | null>> {
    if (ids.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    return new Map(users.map((u) => [u.id, u.name ?? null]));
  }

  private present(session: SessionRow, currency: string): DrawerSessionDto {
    const totals = drawerTotals(session);
    const closed = session.status !== 'open';
    return {
      id: session.id,
      status: closed ? 'closed' : 'open',
      currency,
      blind: false,
      openingAmount: totals.openingAmount,
      // A closed session keeps what was recorded at close; an open one shows
      // the live figure from the same function close uses.
      expectedAmount:
        closed && session.expectedAmount !== null
          ? fromMinor(toMinor(session.expectedAmount))
          : totals.expectedAmount,
      actualAmount: decimalOrNull(session.actualAmount),
      difference: decimalOrNull(session.difference),
      denominations:
        (session.denominations as Record<string, number> | null) ?? null,
      notes: session.notes ?? null,
      openedAt: session.openedAt,
      closedAt: session.closedAt ?? null,
      openedBy: user(session.openedBy),
      closedBy: user(session.closedBy),
      varianceOwner: user(session.openedBy),
      totals,
    };
  }

  private async presentDetail(
    session: SessionRow,
    currency: string,
  ): Promise<DrawerSessionDetailDto> {
    const names = await this.actorNames(movementActorIds(session));
    return {
      ...this.present(session, currency),
      movements: drawerMovements(session, names),
    };
  }

  private findSession(restaurantId: string, id: string) {
    return this.prisma.cashDrawerSession.findFirst({
      where: { id, restaurantId },
      include: { openedBy: USER_SELECT, closedBy: USER_SELECT },
    });
  }

  /**
   * Open the drawer. One open session per business (D5), enforced by the
   * partial unique index `cash_drawer_sessions_one_open` (BE-FIN-02): two
   * tablets tapping Open together get one session and one 409
   * `DRAWER_ALREADY_OPEN` naming it.
   */
  async openDrawer(
    restaurantId: string,
    userId: string,
    dto: OpenDrawerDto,
  ): Promise<DrawerSessionResponseDto> {
    const existing = await this.prisma.cashDrawerSession.findFirst({
      where: { restaurantId, status: 'open' },
      select: { id: true },
    });
    if (existing) throw CashDrawerService.alreadyOpen(existing.id);

    let id: string;
    try {
      id = await this.prisma.$transaction(async (tx) => {
        const created = await tx.cashDrawerSession.create({
          data: {
            restaurantId,
            openedById: userId,
            openingAmount: dto.openingAmount,
            status: 'open',
          },
          select: { id: true },
        });
        await tx.auditLog.create({
          data: {
            restaurantId,
            userId,
            action: 'OPEN',
            resource: 'cash_drawer',
            resourceId: created.id,
            details: { openingAmount: dto.openingAmount },
          },
        });
        return created.id;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        const winner = await this.prisma.cashDrawerSession.findFirst({
          where: { restaurantId, status: 'open' },
          select: { id: true },
        });
        throw CashDrawerService.alreadyOpen(winner?.id);
      }
      throw error;
    }

    this.logger.log(
      `Cash drawer opened for restaurant ${restaurantId} by user ${userId}`,
    );
    const [session, currency] = await Promise.all([
      this.findSession(restaurantId, id),
      this.currencyOf(restaurantId),
    ]);
    if (!session) throw new NotFoundException('Cash drawer session not found');
    return {
      message: 'Cash drawer opened',
      session: await this.presentDetail(session, currency),
    };
  }

  /**
   * A manager's "Open drawer" with no sale (tauri-offline-brief §3.10): the
   * till kicks its printer's drawer port itself; this writes the audit row
   * (`cash_drawer.no_sale`), linked to the open session when there is one.
   * No money moves, so the drawer ledger is untouched.
   */
  async recordNoSale(
    restaurantId: string,
    userId: string,
    dto: NoSaleDto,
  ): Promise<NoSaleResponseDto> {
    const open = await this.prisma.cashDrawerSession.findFirst({
      where: { restaurantId, status: 'open' },
      orderBy: { openedAt: 'desc' },
      select: { id: true },
    });
    const recordedAt = new Date();
    await this.prisma.auditLog.create({
      data: {
        restaurantId,
        userId,
        action: 'cash_drawer.no_sale',
        resource: 'cash_drawer',
        resourceId: open?.id ?? null,
        details: {
          reason: dto.reason?.trim() || null,
          printerName: dto.printerName?.trim() || null,
        } as object,
        createdAt: recordedAt,
      },
    });
    return {
      recordedAt: recordedAt.toISOString(),
      sessionId: open?.id ?? null,
    };
  }

  /**
   * The open session with its server-computed ledger and movements
   * (BE-FIN-01), or `session: null` with the last close when the drawer is
   * closed.
   */
  async getCurrentSession(
    restaurantId: string,
  ): Promise<CurrentDrawerResponseDto> {
    const [session, lastClosed, currency] = await Promise.all([
      this.prisma.cashDrawerSession.findFirst({
        where: { restaurantId, status: 'open' },
        orderBy: { openedAt: 'desc' },
        include: { openedBy: USER_SELECT, closedBy: USER_SELECT },
      }),
      this.prisma.cashDrawerSession.findFirst({
        where: { restaurantId, status: 'closed' },
        orderBy: { closedAt: 'desc' },
        select: {
          id: true,
          closedAt: true,
          difference: true,
          closedBy: USER_SELECT,
        },
      }),
      this.currencyOf(restaurantId),
    ]);

    return {
      blind: false,
      session: session ? await this.presentDetail(session, currency) : null,
      lastClosed: lastClosed
        ? {
            id: lastClosed.id,
            closedAt: lastClosed.closedAt ?? null,
            closedBy: user(lastClosed.closedBy),
            difference: decimalOrNull(lastClosed.difference),
          }
        : null,
      currency,
      varianceNoteThreshold: drawerVarianceNoteThreshold(currency),
      asOf: new Date().toISOString(),
      // OFF-06: tills that may hold offline sales (the close screen warns).
      devices: session
        ? await this.devicesHoldingSales(restaurantId, session.openedAt)
        : [],
    };
  }

  /**
   * Check a denomination count before anything is locked (BE-FIN-23): known
   * keys for the business currency, whole counts ≥ 0, and a face-value sum
   * equal to `actualAmount` to the paisa.
   */
  private static assertCount(dto: CloseDrawerDto, currency: string): void {
    if (dto.denominations === undefined || dto.denominations === null) return;
    const set = denominationsFor(currency);
    if (!set) {
      throw CashDrawerService.countMismatch(
        `${currency} has no note and coin set. Enter the counted total instead.`,
      );
    }
    const byKey = new Map(set.map((d) => [d.key, d]));
    let sumMinor = 0;
    for (const [key, count] of Object.entries(dto.denominations)) {
      const d = byKey.get(key);
      if (!d) {
        throw CashDrawerService.countMismatch(
          `"${key}" is not a ${currency} note or coin.`,
        );
      }
      if (
        typeof count !== 'number' ||
        !Number.isInteger(count) ||
        count < 0 ||
        count > 1_000_000
      ) {
        throw CashDrawerService.countMismatch(
          `The count for ${key} must be a whole number of 0 or more.`,
        );
      }
      sumMinor += Math.round(d.value * 100) * count;
    }
    if (sumMinor !== toMinor(dto.actualAmount)) {
      throw CashDrawerService.countMismatch(
        'The notes and coins counted do not add up to the counted total.',
      );
    }
  }

  /**
   * Close the drawer under a row lock (BE-FIN-03). The open session is locked
   * with `SELECT … FOR UPDATE`; `recordTransaction` takes the same lock inside
   * every cash payment/refund transaction, so a sale either commits before
   * the lock (and is in both `cashIn` and `expectedAmount`) or waits and then
   * finds no open session. The update is conditional on `status = 'open'`;
   * a close that lost the race gets 409 `DRAWER_NOT_OPEN`. The audit row is
   * in the same transaction.
   */
  async closeDrawer(
    restaurantId: string,
    userId: string,
    dto: CloseDrawerDto,
    opts: {
      blind?: boolean;
      /**
       * QA P2-7: the closer's business role. Someone else's drawer may only
       * be closed by MANAGER+; absent = not a manager.
       */
      role?: string | null;
    } = {},
  ): Promise<DrawerSessionResponseDto> {
    const currency = await this.currencyOf(restaurantId);
    CashDrawerService.assertCount(dto, currency);

    const outcome = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        LOCK_OPEN_SESSION_SQL,
        restaurantId,
      );
      const id = locked?.[0]?.id;
      if (!id || (dto.sessionId && dto.sessionId !== id)) {
        throw CashDrawerService.notOpen();
      }
      const session = await tx.cashDrawerSession.findFirst({
        where: { id, restaurantId, status: 'open' },
      });
      if (!session) throw CashDrawerService.notOpen();
      // QA P2-7: the opener counts their own drawer; closing anyone else's
      // is a manager's call. The variance stays the opener's (below).
      if (
        session.openedById !== userId &&
        !CashDrawerService.canCloseOthers(opts.role)
      ) {
        throw new ForbiddenException({
          code: 'DRAWER_CLOSE_NOT_OPENER',
          message:
            'Only the person who opened this drawer, or a manager, can close it.',
        });
      }

      const totals = drawerTotals(session);
      const expectedMinor = toMinor(totals.expectedAmount);
      const actualMinor = toMinor(dto.actualAmount);
      const difference = fromMinor(actualMinor - expectedMinor);
      const notes = dto.notes?.trim() || null;
      if (!notes && drawerNoteRequired(difference, currency)) {
        throw new BadRequestException({
          code: 'DRAWER_NOTE_REQUIRED',
          message:
            'Say what happened: the count is off by enough to need a note.',
          // A blind count (STAFF) never learns the difference, only that a
          // note is needed.
          details: opts.blind
            ? { threshold: drawerVarianceNoteThreshold(currency) }
            : { threshold: drawerVarianceNoteThreshold(currency), difference },
        });
      }

      const updated = await tx.cashDrawerSession.updateMany({
        where: { id, restaurantId, status: 'open' },
        data: {
          status: 'closed',
          closedById: userId,
          expectedAmount: totals.expectedAmount,
          actualAmount: dto.actualAmount,
          difference,
          denominations: dto.denominations
            ? (dto.denominations as object)
            : undefined,
          notes,
          closedAt: new Date(),
        },
      });
      if (updated.count === 0) throw CashDrawerService.notOpen();

      await tx.auditLog.create({
        data: {
          restaurantId,
          userId,
          action: 'CLOSE',
          resource: 'cash_drawer',
          resourceId: id,
          details: {
            expectedAmount: totals.expectedAmount,
            actualAmount: dto.actualAmount,
            difference,
            // QA P2-7: the shift the variance belongs to.
            openedBy: session.openedById,
            ...(session.openedById !== userId && { closedForOpener: true }),
          },
        },
      });
      return { id, difference };
    });

    this.logger.log(
      `Cash drawer closed for restaurant ${restaurantId}. Difference: ${outcome.difference}`,
    );
    const session = await this.findSession(restaurantId, outcome.id);
    if (!session) throw new NotFoundException('Cash drawer session not found');
    return {
      message: 'Cash drawer closed',
      session: await this.presentDetail(session, currency),
    };
  }

  async getHistory(
    restaurantId: string,
    options?: { limit?: number; offset?: number },
  ): Promise<DrawerHistoryResponseDto> {
    const limit = options?.limit || 20;
    const offset = options?.offset || 0;

    const [sessions, total, currency] = await Promise.all([
      this.prisma.cashDrawerSession.findMany({
        where: { restaurantId },
        orderBy: { openedAt: 'desc' },
        take: limit,
        skip: offset,
        include: { openedBy: USER_SELECT, closedBy: USER_SELECT },
      }),
      this.prisma.cashDrawerSession.count({ where: { restaurantId } }),
      this.currencyOf(restaurantId),
    ]);

    return {
      sessions: sessions.map((s) => this.present(s, currency)),
      total,
    };
  }

  async getSessionById(
    restaurantId: string,
    sessionId: string,
  ): Promise<DrawerSessionResponseDto> {
    const [session, currency] = await Promise.all([
      this.findSession(restaurantId, sessionId),
      this.currencyOf(restaurantId),
    ]);
    if (!session) {
      throw new NotFoundException('Cash drawer session not found');
    }
    return { session: await this.presentDetail(session, currency) };
  }

  /**
   * Append a cash movement to the open drawer session.
   *
   * Pass the caller's transaction (`tx`) so the entry commits or rolls back
   * with the payment/refund that caused it. The open session is row-locked
   * first (the same lock close takes, BE-FIN-03), so the movement can never
   * land in a session after its expected amount was computed. Without a
   * `tx` the append runs in its own transaction.
   * Returns false (and logs) when no drawer session is open.
   */
  async recordTransaction(
    restaurantId: string,
    transaction: CashTransaction,
    tx?: DrawerTx,
  ): Promise<boolean> {
    if (!tx) {
      return this.prisma.$transaction((inner) =>
        this.recordTransaction(restaurantId, transaction, inner),
      );
    }
    const locked = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      LOCK_OPEN_SESSION_SQL,
      restaurantId,
    );
    const id = locked?.[0]?.id;
    if (!id) {
      this.logger.warn(
        `No open cash drawer session for restaurant ${restaurantId}, skipping transaction record`,
      );
      return false;
    }

    const field =
      transaction.type === 'refund' || transaction.type === 'payout'
        ? 'cashOut'
        : 'cashIn';

    await tx.cashDrawerSession.update({
      where: { id, restaurantId },
      data: {
        [field]: { push: transaction as unknown as Prisma.InputJsonValue },
      },
    });
    return true;
  }

  /**
   * OFF-06 (brief §8.3, BE-OFF-10): cash a till took offline, recorded when
   * it syncs, in the session that was open when it was taken (`at`, the
   * device's capture time). In the caller's transaction.
   *
   * - That session is still open: appended as usual, under the open-session
   *   lock (`open`).
   * - It has closed since: appended to it as late cash (`late: true`) under
   *   that session's row lock, its expected amount and variance recomputed
   *   from the count already recorded, and an audit row (`late`).
   * - No session was open then: in no drawer (`none`); the caller warns
   *   `CASH_NOT_IN_DRAWER` and flags it for the manager.
   */
  async recordOfflineCash(
    restaurantId: string,
    transaction: CashTransaction,
    at: Date,
    tx: DrawerTx & Pick<Prisma.TransactionClient, 'auditLog'>,
  ): Promise<{ outcome: 'open' | 'late' | 'none'; sessionId?: string }> {
    const session = await tx.cashDrawerSession.findFirst({
      where: {
        restaurantId,
        openedAt: { lte: at },
        OR: [{ status: 'open' }, { closedAt: { gt: at } }],
      },
      orderBy: { openedAt: 'desc' },
      select: { id: true, status: true },
    });
    if (!session) return { outcome: 'none' };
    // Lock the chosen session by id (the same lock close takes on the open
    // one) and re-read it: a close that landed meanwhile makes it late cash.
    const locked = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      LOCK_SESSION_BY_ID_SQL,
      session.id,
      restaurantId,
    );
    if (!locked?.[0]?.id) return { outcome: 'none' };
    const row = await tx.cashDrawerSession.findFirst({
      where: { id: session.id, restaurantId },
    });
    if (!row) return { outcome: 'none' };
    return this.appendCashIn(restaurantId, row, transaction, at, tx);
  }

  /**
   * QA P0-3: whether the business keeps cash drawers (has ever opened one).
   * A business that never has takes cash with no drawer; one that has must
   * have the drawer open to take cash online.
   */
  async usesDrawers(
    restaurantId: string,
    tx?: Pick<Prisma.TransactionClient, 'cashDrawerSession'>,
  ): Promise<boolean> {
    const any = await (tx ?? this.prisma).cashDrawerSession.findFirst({
      where: { restaurantId },
      select: { id: true },
    });
    return any !== null;
  }

  /**
   * QA P0-3: whether a drawer session is open now (a plain read; the payment
   * re-checks under the session lock in its transaction).
   */
  async hasOpenSession(restaurantId: string): Promise<boolean> {
    const open = await this.prisma.cashDrawerSession.findFirst({
      where: { restaurantId, status: 'open' },
      select: { id: true },
    });
    return open !== null;
  }

  /**
   * QA P0-3: a manager records cash taken online while no drawer was open as
   * late cash in the most recent session (the OFF-06 late-cash path): its
   * expected amount and variance are recomputed and a `LATE_CASH` audit row
   * written, in the caller's transaction. A session opened meanwhile takes
   * it as an ordinary sale (`open`). `none` = the business has no session.
   */
  async recordLateCash(
    restaurantId: string,
    transaction: CashTransaction,
    tx: DrawerTx & Pick<Prisma.TransactionClient, 'auditLog'>,
  ): Promise<{ outcome: 'open' | 'late' | 'none'; sessionId?: string }> {
    const latest = await tx.cashDrawerSession.findFirst({
      where: { restaurantId },
      orderBy: { openedAt: 'desc' },
      select: { id: true },
    });
    if (!latest) return { outcome: 'none' };
    const locked = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      LOCK_SESSION_BY_ID_SQL,
      latest.id,
      restaurantId,
    );
    if (!locked?.[0]?.id) return { outcome: 'none' };
    const row = await tx.cashDrawerSession.findFirst({
      where: { id: latest.id, restaurantId },
    });
    if (!row) return { outcome: 'none' };
    return this.appendCashIn(
      restaurantId,
      row,
      transaction,
      new Date(transaction.performedAt),
      tx,
    );
  }

  /**
   * Append cash to a locked session: as usual while it is open; as late cash
   * once closed (expected amount and variance recomputed from the count
   * already recorded, and a `LATE_CASH` audit row).
   */
  private async appendCashIn(
    restaurantId: string,
    row: Prisma.CashDrawerSessionGetPayload<object>,
    transaction: CashTransaction,
    at: Date,
    tx: DrawerTx & Pick<Prisma.TransactionClient, 'auditLog'>,
  ): Promise<{ outcome: 'open' | 'late'; sessionId: string }> {
    if (row.status === 'open') {
      await tx.cashDrawerSession.update({
        where: { id: row.id, restaurantId },
        data: {
          cashIn: { push: transaction as unknown as Prisma.InputJsonValue },
        },
      });
      return { outcome: 'open', sessionId: row.id };
    }
    const entry = { ...transaction, late: true } satisfies CashTransaction;
    const cashIn = [
      ...((Array.isArray(row.cashIn) ? row.cashIn : []) as unknown[]),
      entry,
    ];
    const totals = drawerTotals({ ...row, cashIn });
    const actual = row.actualAmount === null ? null : toMinor(row.actualAmount);
    const difference =
      actual === null
        ? null
        : fromMinor(actual - toMinor(totals.expectedAmount));
    await tx.cashDrawerSession.update({
      where: { id: row.id, restaurantId },
      data: {
        cashIn: { push: entry as unknown as Prisma.InputJsonValue },
        expectedAmount: totals.expectedAmount,
        ...(difference !== null && { difference }),
      },
    });
    // QA-5: a delivery rider's collection has no staff user (`rider`).
    const byRider = transaction.performedBy === 'rider';
    await tx.auditLog.create({
      data: {
        restaurantId,
        userId: byRider ? null : transaction.performedBy,
        action: 'LATE_CASH',
        resource: 'cash_drawer',
        resourceId: row.id,
        details: {
          amount: transaction.amount,
          paymentId: transaction.paymentId ?? null,
          capturedAt: at.toISOString(),
          expectedAmount: totals.expectedAmount,
          ...(difference !== null && { difference }),
          ...(byRider && { via: 'rider_link' }),
        },
      },
    });
    return { outcome: 'late', sessionId: row.id };
  }

  /**
   * OFF-06 (brief §8.3): the shared tills that may still hold offline sales
   * for the close screen: unsent commands at their last heartbeat, or not
   * seen for 10 minutes since `since` (the session's opening). Names and
   * counts only.
   */
  async devicesHoldingSales(
    restaurantId: string,
    since: Date,
    now: Date = new Date(),
  ): Promise<DrawerDeviceWarningDto[]> {
    // A warning, never a reason to fail the drawer read.
    let devices: Array<{
      id: string;
      name: string;
      seriesCode: string | null;
      lastSeenAt: Date | null;
      outboxPending: number | null;
      outboxPendingAt: Date | null;
    }> = [];
    try {
      devices = await this.prisma.device.findMany({
        where: { restaurantId, kind: 'shared', revokedAt: null },
        select: {
          id: true,
          name: true,
          seriesCode: true,
          lastSeenAt: true,
          outboxPending: true,
          outboxPendingAt: true,
        },
        orderBy: { name: 'asc' },
      });
    } catch (error) {
      this.logger.warn(
        `Could not read devices for the drawer warning (${restaurantId}): ${(error as Error)?.message}`,
      );
    }
    const silentAfter = now.getTime() - 10 * 60_000;
    const out: DrawerDeviceWarningDto[] = [];
    for (const d of devices) {
      const unsynced = (d.outboxPending ?? 0) > 0;
      const seen = d.lastSeenAt?.getTime() ?? null;
      const silent =
        seen !== null && seen >= since.getTime() && seen < silentAfter;
      if (!unsynced && !silent) continue;
      out.push({
        id: d.id,
        name: d.name,
        code: d.seriesCode?.trim() || null,
        outboxPending: d.outboxPending ?? null,
        lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
        reason: unsynced ? 'unsynced' : 'silent',
      });
    }
    return out;
  }

  /**
   * The warning for cash that `recordTransaction` could not put in a drawer
   * (it returned false), or undefined when there is nothing to tell the
   * cashier (load benchmark #5).
   *
   * Drawers are optional: a business that has never opened one doesn't use
   * them, and nagging it on every cash sale would only teach staff to ignore
   * the warning. Once a business has opened a drawer at least once, cash
   * taken while none is open is almost always a forgotten open, and that
   * cash is missing from the day's count, so the response says so.
   *
   * Called after the payment has committed, so it must never throw: if the
   * lookup fails the cash is still in no drawer, and the warning is the
   * accurate answer.
   */
  async unrecordedCashWarning(
    restaurantId: string,
    kind: 'payment' | 'refund',
  ): Promise<DrawerWarning | undefined> {
    let usesDrawers = true;
    try {
      const anySession = await this.prisma.cashDrawerSession.findFirst({
        where: { restaurantId },
        select: { id: true },
      });
      usesDrawers = anySession !== null;
    } catch (error) {
      this.logger.warn(
        `Could not check drawer use for restaurant ${restaurantId}: ${(error as Error).message}`,
      );
    }
    if (!usesDrawers) return undefined;
    return {
      code: 'CASH_NOT_IN_DRAWER',
      message:
        kind === 'refund'
          ? "No cash drawer is open, so this cash refund isn't taken out of any drawer's count."
          : "No cash drawer is open, so this cash isn't in any drawer's count. Open the drawer before taking more cash.",
    };
  }
}
