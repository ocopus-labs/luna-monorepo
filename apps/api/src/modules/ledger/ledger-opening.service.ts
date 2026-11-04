import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, type LedgerOpening } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import {
  holdBooksOpen,
  periodClosed,
  touchAccounting,
} from 'src/lib/accounting';
import { PrismaService } from 'src/modules/prisma';
import { ZERO, dec, paisa, type Dec } from './journal-math';
import {
  accountBalanceAsOf,
  booksBusiness,
  pendingPostings,
  stockLedgerValueAsOf,
  type BooksBusiness,
} from './books-figures';
import { LedgerProjector } from './ledger-projector';
import {
  openingBalancingAmount,
  openingLines,
} from './projections/opening-projection';
import type {
  LedgerOpeningResponseDto,
  PostLedgerOpeningDto,
  SaveLedgerOpeningDto,
} from './dto/books-rx45.dto';

/** Owners post the opening balances (a manager or the accountant drafts them). */
export const OPENING_POSTERS: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
];

/** A stock difference up to this is rounding, not a mismatch. */
export const OPENING_STOCK_TOLERANCE = new Prisma.Decimal('1.00');

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const keyOf = (d: Date) => d.toISOString().slice(0, 10);
const dateOf = (k: string) => new Date(`${k}T00:00:00.000Z`);
const num = (d: Dec) => paisa(d).toNumber();
const unitKeyOf = (id: string) => `opening:${id}`;

type Tx = Prisma.TransactionClient;

export interface OpeningActor {
  userId: string;
  role: string | null;
  ipAddress?: string;
  userAgent?: string;
}

function invalid(reason: string, message: string, index?: number) {
  return new UnprocessableEntityException({
    code: 'LEDGER_OPENING_INVALID',
    message,
    details: { reason, ...(index !== undefined && { index }) },
  });
}

/** The figures the entry is built from, as validated now. */
interface OpeningFigures {
  goLiveDate: string;
  cash: Dec;
  bank: Dec;
  stockDeclared: Dec | null;
  capital: Dec;
  balancingTo: 'capital' | 'retained_earnings';
  debtors: Array<{ customerId: string; amount: Dec }>;
}

/**
 * RX-45 — the opening balances wizard (Finance › Books › Opening balances)
 * for a business that moves to Luna from another system (retail-erp-plan §6
 * M2). The opening trial balance as on the go-live date:
 *
 * - cash and bank as typed (an overdraft negative);
 * - stock: never typed into the books. Stock in hand always equals the stock
 *   ledger, and the opening stock the items were created with is already
 *   there, posted against "Stock added without a purchase" (suspense). The
 *   wizard shows on-hand at WAC beside the old system's figure (a check: a
 *   difference over ₹1 needs confirming) and the entry moves the suspense
 *   (through the go-live day) into equity;
 * - debtors per customer: written to `customer_opening_balances`, which
 *   Receivables reads as an "Opening balance" line receipts can pay;
 * - creditors per supplier: RX-07's supplier openings, posted on their own
 *   (Dr Opening balance adjustment, Cr Creditors); the entry clears that
 *   adjustment account (through the go-live day) into equity;
 * - capital as typed, and the balancing figure on retained earnings (or on
 *   capital when chosen): so the entry always balances, and the service
 *   checks it does before writing.
 *
 * Saved as a draft by MANAGER+ or the accountant; posted (and re-posted with
 * changes) by the owner only, as one journal entry (`opening_balance`, via
 * the outbox: the projector reverses and re-posts on a change). Editable
 * until a closed month covers the go-live date (409 `PERIOD_CLOSED`).
 */
@Injectable()
export class LedgerOpeningService {
  constructor(private readonly prisma: PrismaService) {}

  async get(businessId: string): Promise<LedgerOpeningResponseDto> {
    const biz = await this.biz(businessId);
    const o = await this.prisma.ledgerOpening.findUnique({
      where: { businessId },
    });
    const lockedThrough = await this.lockedThrough(this.prisma, businessId);
    const goLive = o ? keyOf(o.goLiveDate) : null;
    const posted = await this.prisma.customerOpeningBalance.findMany({
      where: { businessId },
      select: { customerId: true, amount: true, paid: true },
    });
    const debtorRows = shownDebtors(o, posted, this.debtorsOf(o?.debtors));
    const names = await this.customerNames(
      businessId,
      debtorRows.map((d) => d.customerId),
    );
    const creditors = await this.openingCreditors(businessId, biz.currency);
    const figures = await this.computedFor(biz, o);
    const inputs = savedInputs(o);
    const cleared = clearedBalances(o, figures);
    const entry = openingEntry({ ...inputs, ...cleared, debtors: debtorRows });
    const postedByName = await this.userName(o?.postedBy);
    const books = booksFields(figures);
    const pending = await pendingPostings(this.prisma, businessId);
    return {
      status: openingStatus(o),
      currency: o ? o.currency : biz.currency,
      today: biz.today,
      lockedThrough,
      goLiveDate: goLive,
      cash: num(inputs.cash),
      bank: num(inputs.bank),
      stockDeclared: optionalNum(o?.stockDeclared),
      capital: num(inputs.capital),
      balancingTo: inputs.balancingTo,
      debtors: debtorLines(debtorRows, names, posted),
      ...creditorLines(creditors),
      stockOnHand: books.stockOnHand,
      stockSuspense: num(cleared.stockSuspense),
      openingAdjustment: num(cleared.openingAdjustment),
      balancingAmount: num(entry.balancingAmount),
      ...entryTotals(entry.lines),
      editable: isEditable(goLive, lockedThrough),
      entriesBeforeGoLive: books.entriesBeforeGoLive,
      postedAt: postedAtOf(o),
      postedByName,
      pending: pending.pending + pending.failing,
    };
  }

  /** Save the inputs as a draft (MANAGER+ / accountant). A posted opening is changed by posting. */
  async saveDraft(
    businessId: string,
    dto: SaveLedgerOpeningDto,
    actor: OpeningActor,
  ): Promise<LedgerOpeningResponseDto> {
    const biz = await this.biz(businessId);
    const f = this.validate(dto, biz);
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, businessId);
      const existing = await tx.ledgerOpening.findUnique({
        where: { businessId },
        select: { id: true, status: true, goLiveDate: true },
      });
      await this.writeDraftInTx(tx, { businessId, biz, f, actor, existing });
    });
    return this.get(businessId);
  }

  /**
   * RX-16: where a customer import's opening balances go: the draft's
   * status, its go-live date and the amounts already on it.
   */
  async importTarget(businessId: string): Promise<{
    status: 'none' | 'draft' | 'posted';
    goLiveDate: string | null;
    debtors: Map<string, number>;
  }> {
    const o = await this.prisma.ledgerOpening.findUnique({
      where: { businessId },
    });
    return {
      status: openingStatus(o),
      goLiveDate: o ? keyOf(o.goLiveDate) : null,
      debtors: new Map(
        this.debtorsOf(o?.debtors).map((d) => [d.customerId, num(d.amount)]),
      ),
    };
  }

  /**
   * RX-16: put imported customer balances on the opening balances draft
   * (each customer's amount replaced, an amount of 0 taking the customer
   * off; the rest of the draft kept), under
   * the same lock and checks as a draft saved in the wizard. A new draft is
   * as on `asOf`; an existing one keeps its go-live date. The owner posts
   * it in Finance › Books › Opening balances, as with any draft.
   */
  async importDebtors(
    businessId: string,
    debtors: ReadonlyArray<{ customerId: string; amount: number }>,
    asOf: string,
    actor: OpeningActor,
  ): Promise<void> {
    if (!debtors.length) return;
    const biz = await this.biz(businessId);
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, businessId);
      const o = await tx.ledgerOpening.findUnique({ where: { businessId } });
      const merged = new Map(
        this.debtorsOf(o?.debtors).map((d) => [d.customerId, num(d.amount)]),
      );
      for (const d of debtors) {
        if (d.amount > 0) merged.set(d.customerId, d.amount);
        else merged.delete(d.customerId);
      }
      const inputs = savedInputs(o);
      const f = this.validate(
        {
          goLiveDate: o ? keyOf(o.goLiveDate) : asOf,
          cash: num(inputs.cash),
          bank: num(inputs.bank),
          stockDeclared: optionalNum(o?.stockDeclared),
          capital: num(inputs.capital),
          balancingTo: inputs.balancingTo,
          debtors: [...merged].map(([customerId, amount]) => ({
            customerId,
            amount,
          })),
        },
        biz,
      );
      await this.writeDraftInTx(tx, {
        businessId,
        biz,
        f,
        actor,
        existing: o,
        source: 'import',
      });
    });
  }

  private async writeDraftInTx(
    tx: Tx,
    w: {
      businessId: string;
      biz: BooksBusiness;
      f: OpeningFigures;
      actor: OpeningActor;
      existing: { status: string; goLiveDate: Date } | null;
      source?: 'import';
    },
  ): Promise<void> {
    const { businessId, f, actor, existing } = w;
    if (existing?.status === 'posted') {
      throw new ConflictException({
        code: 'LEDGER_OPENING_INVALID',
        message:
          'These opening balances are posted. The owner changes them by posting again.',
        details: { reason: 'posted' },
      });
    }
    await this.assertOpen(tx, businessId, f.goLiveDate, existing?.goLiveDate);
    await this.assertCustomers(tx, businessId, f.debtors);
    const data = this.inputColumns(f, w.biz, actor.userId);
    await tx.ledgerOpening.upsert({
      where: { businessId },
      create: { businessId, ...data },
      update: data,
    });
    await tx.auditLog.create({
      data: {
        businessId,
        userId: actor.userId,
        action: 'ledger.opening_saved',
        resource: 'ledger',
        resourceId: businessId,
        details: {
          goLiveDate: f.goLiveDate,
          debtors: f.debtors.length,
          ...(w.source && { source: w.source }),
        },
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      },
    });
  }

  /**
   * Post (or re-post) the opening balances: owner only. Brings the books up
   * to date first (the suspense and adjustment balances it clears are read
   * from them), refuses while documents still wait to post, checks the stock
   * figure, then writes the customers' openings, the computed figures and
   * the outbox row in one transaction.
   */
  async post(
    businessId: string,
    dto: PostLedgerOpeningDto,
    actor: OpeningActor,
  ): Promise<LedgerOpeningResponseDto> {
    assertPoster(actor);
    const biz = await this.biz(businessId);
    const f = this.validate(dto, biz);
    await new LedgerProjector(this.prisma)
      .drain(200, { businessId })
      .catch(() => undefined);
    await this.assertNothingPending(businessId);
    await this.prisma.$transaction(
      (tx) => this.postInTx(tx, { biz, f, dto, actor }),
      { maxWait: 10_000, timeout: 30_000 },
    );
    // Post it now rather than on the next tick (best effort).
    await new LedgerProjector(this.prisma)
      .drain(50, { businessId })
      .catch(() => undefined);
    return this.get(businessId);
  }

  // ── Internals ─────────────────────────────────────────────────────────

  /**
   * Refuses while other documents wait to post. Our own outbox row may be
   * waiting from an earlier post: it doesn't move the balances read here
   * (they leave the opening's unit out).
   */
  private async assertNothingPending(businessId: string): Promise<void> {
    const waiting = await pendingPostings(this.prisma, businessId);
    const ownPending = await this.prisma.accountingOutbox.count({
      where: { businessId, docType: 'opening_balance', projectedAt: null },
    });
    const others = waiting.pending + waiting.failing - ownPending;
    if (others > 0) {
      throw new ConflictException({
        code: 'LEDGER_POSTING_PENDING',
        message:
          'Some documents are still being posted to the books. Try again in a minute.',
        details: { pending: others },
      });
    }
  }

  /** The post itself, in one transaction (see `post`). */
  private async postInTx(tx: Tx, p: PostContext): Promise<void> {
    const { biz, f, dto, actor } = p;
    const businessId = biz.businessId;
    await this.lock(tx, businessId);
    const existing = await tx.ledgerOpening.findUnique({
      where: { businessId },
      select: { id: true, goLiveDate: true, version: true, status: true },
    });
    await this.assertOpen(tx, businessId, f.goLiveDate, existing?.goLiveDate);
    await this.assertCustomers(tx, businessId, f.debtors);
    const computed = await this.computed(
      tx,
      biz,
      f.goLiveDate,
      existing?.id ?? null,
    );
    if (!dto.acceptStockDifference) assertStockMatches(f, computed);
    const entry = openingEntry({ ...f, ...computed });
    // The entry must balance before anything is written (buildLines
    // throws otherwise; the journal's deferred trigger is the last line).
    assertOpeningBalanced(entry.lines);
    await this.writeCustomerOpenings(tx, {
      businessId,
      currency: biz.currency,
      f,
      userId: actor.userId,
    });
    const data = {
      ...this.inputColumns(f, biz, actor.userId),
      capital: entry.capital.toFixed(2),
      status: 'posted',
      stockSuspense: computed.stockSuspense.toFixed(2),
      openingAdjustment: computed.openingAdjustment.toFixed(2),
      balancingAmount: entry.balancingAmount.toFixed(2),
      postedAt: new Date(),
      postedBy: actor.userId,
    };
    const row = await tx.ledgerOpening.upsert({
      where: { businessId },
      create: { businessId, ...data },
      update: { ...data, version: { increment: 1 } },
      select: { id: true, version: true },
    });
    await touchAccounting(tx, {
      businessId,
      docType: 'opening_balance',
      docIds: [row.id],
    });
    await tx.auditLog.create({
      data: {
        businessId,
        userId: actor.userId,
        action: postAction(existing?.status),
        resource: 'ledger',
        resourceId: businessId,
        details: {
          openingId: row.id,
          version: row.version,
          goLiveDate: f.goLiveDate,
          debtors: f.debtors.length,
          balancingTo: f.balancingTo,
          balancingAmount: entry.balancingAmount.toFixed(2),
          ...(dto.acceptStockDifference && {
            stockDifferenceAccepted: true,
          }),
        },
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      },
    });
  }

  private async biz(businessId: string): Promise<BooksBusiness> {
    const biz = await booksBusiness(this.prisma, businessId);
    if (!biz) throw new NotFoundException('Business not found');
    return biz;
  }

  private async lockedThrough(
    db: Tx | PrismaService,
    businessId: string,
  ): Promise<string | null> {
    const lock = await db.ledgerPeriodLock.findUnique({
      where: { businessId },
      select: { lockedThrough: true },
    });
    return lock ? keyOf(lock.lockedThrough) : null;
  }

  private async lock(tx: Tx, businessId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ledger-opening:${businessId}`}))`;
  }

  /** Neither the new go-live date nor a posted one may be in a closed month. */
  private async assertOpen(
    tx: Tx,
    businessId: string,
    goLive: string,
    previous: Date | null | undefined,
  ): Promise<void> {
    // The shared side of the close lock: a close can't commit before we do.
    await holdBooksOpen(tx, businessId);
    const lockedThrough = await this.lockedThrough(tx, businessId);
    if (!lockedThrough) return;
    for (const day of [previous ? keyOf(previous) : null, goLive]) {
      if (day && day <= lockedThrough) throw periodClosed(lockedThrough, day);
    }
  }

  private validate(
    dto: SaveLedgerOpeningDto,
    biz: BooksBusiness,
  ): OpeningFigures {
    const goLive = dto.goLiveDate;
    if (!isGoLiveDate(goLive, biz.today)) {
      throw invalid(
        'go_live_date',
        'Pick a go-live date that is today or earlier.',
      );
    }
    const debtors = validDebtors(dto.debtors);
    return {
      goLiveDate: goLive,
      cash: paisa(dec(dto.cash)),
      bank: paisa(dec(dto.bank)),
      stockDeclared: optionalPaisa(dto.stockDeclared),
      capital: paisa(dec(dto.capital)),
      balancingTo: dto.balancingTo,
      debtors,
    };
  }

  private async assertCustomers(
    tx: Tx,
    businessId: string,
    debtors: OpeningFigures['debtors'],
  ): Promise<void> {
    if (!debtors.length) return;
    const ids = debtors.map((d) => d.customerId);
    const found = await tx.customer.findMany({
      where: { businessId, id: { in: ids }, status: { not: 'merged' } },
      select: { id: true },
    });
    const ok = new Set(found.map((c) => c.id));
    const index = ids.findIndex((id) => !ok.has(id));
    if (index >= 0) {
      throw invalid('customer', 'That customer isn’t on this business.', index);
    }
  }

  private inputColumns(f: OpeningFigures, biz: BooksBusiness, userId: string) {
    return {
      currency: biz.currency,
      goLiveDate: dateOf(f.goLiveDate),
      cash: f.cash.toFixed(2),
      bank: f.bank.toFixed(2),
      stockDeclared: f.stockDeclared ? f.stockDeclared.toFixed(2) : null,
      capital: f.capital.toFixed(2),
      balancingTo: f.balancingTo,
      debtors: f.debtors.map((d) => ({
        customerId: d.customerId,
        amount: d.amount.toFixed(2),
      })),
      updatedBy: userId,
    };
  }

  /**
   * The customers' posted openings become exactly the list: upserted (never
   * below what receipts paid), and a customer dropped from the list removed
   * (refused once a receipt paid part of it).
   */
  private async writeCustomerOpenings(
    tx: Tx,
    w: CustomerOpeningsWrite,
  ): Promise<void> {
    const { businessId } = w;
    // Locked in a fixed order first: a receipt paying an opening raises
    // `paid` under its own row lock, so `paid` read here is final until we
    // commit (a receipt never removes a row; we never take a customer lock).
    await tx.$queryRaw`SELECT "id" FROM "customer_opening_balances"
      WHERE "business_id" = ${businessId} ORDER BY "customer_id" FOR UPDATE`;
    const current = await tx.customerOpeningBalance.findMany({
      where: { businessId },
      select: { id: true, customerId: true, paid: true },
    });
    const keep = new Set(w.f.debtors.map((d) => d.customerId));
    for (const c of current) {
      if (!keep.has(c.customerId)) await removeOpening(tx, businessId, c);
    }
    const byCustomer = new Map(current.map((c) => [c.customerId, c]));
    for (const d of w.f.debtors) {
      assertNotBelowPaid(d, byCustomer.get(d.customerId));
      await upsertOpening(tx, w, d);
    }
  }

  /**
   * What the books say through the go-live day (leaving the opening's own
   * entries out): the opening stock in suspense, the supplier openings in
   * the adjustment account, stock on hand at WAC, and how many other
   * entries are dated before the go-live day.
   */
  private async computed(
    db: Tx | PrismaService,
    biz: BooksBusiness,
    goLive: string,
    openingId: string | null,
  ): Promise<{
    stockSuspense: Dec;
    openingAdjustment: Dec;
    stockOnHand: Dec;
    entriesBefore: number;
  }> {
    const exclude = openingId ? unitKeyOf(openingId) : null;
    const [suspense, adjustment, onHand, before] = await Promise.all([
      accountBalanceAsOf(db, {
        businessId: biz.businessId,
        code: 'stock_adj.unsourced',
        currency: biz.currency,
        dateKey: goLive,
        excludeUnitKey: exclude,
      }),
      accountBalanceAsOf(db, {
        businessId: biz.businessId,
        code: 'opening_balance',
        currency: biz.currency,
        dateKey: goLive,
        excludeUnitKey: exclude,
      }),
      stockLedgerValueAsOf(db, biz.businessId, goLive, biz.timeZone),
      db.journalEntry.count({
        where: {
          businessId: biz.businessId,
          entryDate: { lt: dateOf(goLive) },
          sourceType: {
            notIn: ['stock_movement', 'supplier_opening', 'opening_balance'],
          },
        },
      }),
    ]);
    // Suspense is a credit (stock taken in); a debit balance is left alone.
    const credit = suspense.negated();
    return {
      stockSuspense: credit.gt(0) ? credit : ZERO(),
      openingAdjustment: adjustment,
      stockOnHand: onHand,
      entriesBefore: before,
    };
  }

  /** Suppliers' RX-07 openings in the business currency (an older amount in another currency is never added in). */
  private openingCreditors(businessId: string, currency: string) {
    return this.prisma.supplier.findMany({
      where: {
        businessId,
        openingBalance: { not: 0 },
        OR: [
          { openingBalanceCurrency: currency },
          { openingBalanceCurrency: null },
        ],
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        openingBalance: true,
        openingBalanceOn: true,
      },
    });
  }

  private async userName(
    userId: string | null | undefined,
  ): Promise<string | null> {
    if (!userId) return null;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { name: true },
    });
    return user?.name ?? null;
  }

  /** The books' figures at the saved go-live date (none without an opening). */
  private computedFor(
    biz: BooksBusiness,
    o: LedgerOpening | null,
  ): Promise<OpeningComputed | null> {
    if (!o) return Promise.resolve(null);
    return this.computed(this.prisma, biz, keyOf(o.goLiveDate), o.id);
  }

  private debtorsOf(raw: unknown): Array<{ customerId: string; amount: Dec }> {
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((r: { customerId?: unknown; amount?: unknown }) =>
      typeof r?.customerId === 'string'
        ? [{ customerId: r.customerId, amount: paisa(dec(r.amount)) }]
        : [],
    );
  }

  private async customerNames(
    businessId: string,
    ids: string[],
  ): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const rows = await this.prisma.customer.findMany({
      where: { businessId, id: { in: ids } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name ?? '']));
  }
}

// ── Pure parts of the wizard ─────────────────────────────────────────────

type Debtor = OpeningFigures['debtors'][number];
type BalancingTo = OpeningFigures['balancingTo'];

/** What `post` runs its transaction with. */
interface PostContext {
  biz: BooksBusiness;
  f: OpeningFigures;
  dto: PostLedgerOpeningDto;
  actor: OpeningActor;
}

/** What the customers' posted openings are rewritten from. */
interface CustomerOpeningsWrite {
  businessId: string;
  currency: string;
  f: OpeningFigures;
  userId: string;
}

/** The books' side of the opening (see `LedgerOpeningService.computed`). */
interface OpeningComputed {
  stockSuspense: Dec;
  openingAdjustment: Dec;
  stockOnHand: Dec;
  entriesBefore: number;
}

/** A customer's posted opening as `writeCustomerOpenings` reads it. */
interface CurrentOpening {
  id: string;
  customerId: string;
  paid: Prisma.Decimal;
}

function assertPoster(actor: OpeningActor): void {
  if (actor.role !== null && !OPENING_POSTERS.includes(actor.role)) {
    throw new ForbiddenException({
      code: 'ROLE_REQUIRED',
      message: 'Only the owner can post the opening balances.',
      details: { required: 'restaurant_owner' },
    });
  }
}

/** `YYYY-MM-DD`, a real calendar day, today or earlier. */
function isGoLiveDate(goLive: string, today: string): boolean {
  if (!DATE_KEY.test(goLive)) return false;
  return keyOf(dateOf(goLive)) === goLive && goLive <= today;
}

/** Each customer once, each amount above zero (to the paisa). */
function validDebtors(rows: SaveLedgerOpeningDto['debtors']): Debtor[] {
  const seen = new Set<string>();
  return rows.map((d, index) => {
    if (seen.has(d.customerId)) {
      throw invalid('duplicate', 'That customer is listed twice.', index);
    }
    seen.add(d.customerId);
    const amount = paisa(dec(d.amount));
    if (!amount.gt(0)) {
      throw invalid('amount', 'Enter an amount above zero.', index);
    }
    return { customerId: d.customerId, amount };
  });
}

const optionalPaisa = (v: unknown): Dec | null =>
  v === null || v === undefined ? null : paisa(dec(v));

const optionalNum = (v: unknown): number | null =>
  v === null || v === undefined ? null : num(dec(v));

/** A difference over the tolerance needs the owner to confirm it. */
function assertStockMatches(
  f: OpeningFigures,
  computed: OpeningComputed,
): void {
  if (f.stockDeclared === null) return;
  const difference = f.stockDeclared.minus(computed.stockOnHand);
  if (!difference.abs().gt(OPENING_STOCK_TOLERANCE)) return;
  throw new UnprocessableEntityException({
    code: 'LEDGER_OPENING_STOCK_MISMATCH',
    message:
      'The stock value differs from the stock on hand at average cost on the go-live date. Fix the stock or confirm the difference.',
    details: {
      declared: num(f.stockDeclared),
      onHand: num(computed.stockOnHand),
      difference: num(difference),
    },
  });
}

/**
 * The opening entry: capital as typed (none when the balancing figure goes
 * to capital), the balancing amount, and the lines.
 */
function openingEntry(x: {
  cash: Dec;
  bank: Dec;
  capital: Dec;
  balancingTo: BalancingTo;
  stockSuspense: Dec;
  openingAdjustment: Dec;
  debtors: readonly Debtor[];
}) {
  const capital = x.balancingTo === 'capital' ? ZERO() : x.capital;
  const figures = {
    cash: x.cash,
    bank: x.bank,
    capital,
    stockSuspense: x.stockSuspense,
    openingAdjustment: x.openingAdjustment,
    debtors: x.debtors,
  };
  const balancingAmount = openingBalancingAmount(figures);
  const lines = openingLines({
    ...figures,
    balancingTo: x.balancingTo,
    balancingAmount,
  });
  return { capital, balancingAmount, lines };
}

type OpeningLine = ReturnType<typeof openingLines>[number];

function assertOpeningBalanced(lines: readonly OpeningLine[]): void {
  const sum = lines.reduce((t, l) => t.plus(paisa(dec(l.amount))), ZERO());
  if (!sum.isZero()) {
    throw invalid('unbalanced', 'The opening balances don’t balance.');
  }
}

/** Σ debits and Σ credits of the entry's lines (to the paisa). */
function entryTotals(lines: readonly OpeningLine[]) {
  let totalDebit = ZERO();
  let totalCredit = ZERO();
  for (const l of lines) {
    const a = paisa(dec(l.amount));
    if (a.gt(0)) totalDebit = totalDebit.plus(a);
    else totalCredit = totalCredit.plus(a.negated());
  }
  return { totalDebit: num(totalDebit), totalCredit: num(totalCredit) };
}

const postAction = (previousStatus: string | undefined) =>
  previousStatus === 'posted'
    ? 'ledger.opening_reposted'
    : 'ledger.opening_posted';

function openingStatus(
  o: LedgerOpening | null,
): LedgerOpeningResponseDto['status'] {
  if (!o) return 'none';
  return o.status === 'posted' ? 'posted' : 'draft';
}

/** The saved inputs (zero and retained earnings with nothing saved). */
function savedInputs(o: LedgerOpening | null) {
  return {
    cash: dec(o?.cash ?? 0),
    bank: dec(o?.bank ?? 0),
    capital: dec(o?.capital ?? 0),
    balancingTo: (o?.balancingTo ?? 'retained_earnings') as BalancingTo,
  };
}

/** What the entry clears: as posted, else as the books say now. */
function clearedBalances(
  o: LedgerOpening | null,
  figures: OpeningComputed | null,
): { stockSuspense: Dec; openingAdjustment: Dec } {
  if (o?.status === 'posted') {
    return {
      stockSuspense: dec(o.stockSuspense),
      openingAdjustment: dec(o.openingAdjustment),
    };
  }
  return {
    stockSuspense: figures?.stockSuspense ?? ZERO(),
    openingAdjustment: figures?.openingAdjustment ?? ZERO(),
  };
}

/** The debtors shown: the posted openings once posted, else the draft's. */
function shownDebtors(
  o: LedgerOpening | null,
  posted: ReadonlyArray<{ customerId: string; amount: Prisma.Decimal }>,
  draft: Debtor[],
): Debtor[] {
  if (o?.status !== 'posted') return draft;
  return posted.map((p) => ({
    customerId: p.customerId,
    amount: dec(p.amount),
  }));
}

function debtorLines(
  rows: readonly Debtor[],
  names: ReadonlyMap<string, string>,
  posted: ReadonlyArray<{ customerId: string; paid: Prisma.Decimal }>,
) {
  const paidOf = new Map(posted.map((p) => [p.customerId, dec(p.paid)]));
  return rows.map((d) => ({
    customerId: d.customerId,
    name: names.get(d.customerId) ?? '',
    amount: num(d.amount),
    paid: num(paidOf.get(d.customerId) ?? ZERO()),
  }));
}

function creditorLines(
  creditors: ReadonlyArray<{
    id: string;
    name: string;
    openingBalance: Prisma.Decimal;
    openingBalanceOn: Date | null;
  }>,
) {
  return {
    creditors: creditors.map((s) => ({
      supplierId: s.id,
      name: s.name,
      amount: num(dec(s.openingBalance)),
      openingOn: s.openingBalanceOn ? keyOf(s.openingBalanceOn) : null,
    })),
    creditorsTotal: num(
      creditors.reduce((t, s) => t.plus(dec(s.openingBalance)), ZERO()),
    ),
  };
}

/** Stock on hand at WAC and earlier entries (null and 0 without figures). */
function booksFields(figures: OpeningComputed | null) {
  if (!figures) return { stockOnHand: null, entriesBeforeGoLive: 0 };
  return {
    stockOnHand: num(figures.stockOnHand),
    entriesBeforeGoLive: figures.entriesBefore,
  };
}

const postedAtOf = (o: LedgerOpening | null) =>
  o?.postedAt ? o.postedAt.toISOString() : null;

/** Editable until a closed month covers the go-live date. */
const isEditable = (goLive: string | null, lockedThrough: string | null) =>
  !goLive || !lockedThrough || goLive > lockedThrough;

/** Drop a customer from the posted openings (refused once a receipt paid part of it). */
async function removeOpening(
  tx: Tx,
  businessId: string,
  c: CurrentOpening,
): Promise<void> {
  if (dec(c.paid).gt(0))
    throw partlyPaidRemoval(c.customerId, num(dec(c.paid)));
  const gone = await tx.customerOpeningBalance.deleteMany({
    where: { id: c.id, businessId, paid: 0 },
  });
  if (gone.count !== 1) throw partlyPaidRemoval(c.customerId, null);
}

const partlyPaidRemoval = (customerId: string, paid: number | null) =>
  new ConflictException({
    code: 'LEDGER_OPENING_BELOW_PAID',
    message:
      'A customer whose opening balance was partly paid can’t be removed.',
    details: { customerId, paid },
  });

/** An opening never goes below what receipts already paid against it. */
function assertNotBelowPaid(
  d: Debtor,
  prior: CurrentOpening | undefined,
): void {
  if (!prior || !d.amount.lt(dec(prior.paid))) return;
  throw new ConflictException({
    code: 'LEDGER_OPENING_BELOW_PAID',
    message:
      'A customer’s opening balance can’t go below what they already paid against it.',
    details: { customerId: d.customerId, paid: num(dec(prior.paid)) },
  });
}

async function upsertOpening(
  tx: Tx,
  w: CustomerOpeningsWrite,
  d: Debtor,
): Promise<void> {
  const figures = {
    amount: d.amount.toFixed(2),
    currency: w.currency,
    asOf: dateOf(w.f.goLiveDate),
  };
  await tx.customerOpeningBalance.upsert({
    where: {
      businessId_customerId: {
        businessId: w.businessId,
        customerId: d.customerId,
      },
    },
    create: {
      businessId: w.businessId,
      customerId: d.customerId,
      ...figures,
      createdBy: w.userId,
    },
    update: figures,
  });
}
