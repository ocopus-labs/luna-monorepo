import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * RX-45: the hard lock for back-office documents. When a month is closed
 * (`ledger_period_locks.locked_through`), a document the user dates (an
 * expense created or edited, a supplier payment, a customer receipt, a
 * purchase bill, a supplier's opening date, the opening balances) can't be
 * written on or before that day: 409 `PERIOD_CLOSED`, with the lock date so
 * the screen can say which day is open. Actions taken *now* on an older
 * document (approving or paying a pending expense, voiding a supplier
 * payment) are not refused: like the till, they post on the first open day.
 *
 * Sales, payments and returns at the till never come through here: they
 * keep their own time and the projector books them on the first open day
 * (RX-28 `bookDate`), so a till never fails because a month is closed.
 * The journal trigger (`journal_period_lock_check`) remains the last line.
 */

type RawClient = {
  $executeRaw?: (query: Prisma.Sql) => unknown;
};

type LockClient = {
  ledgerPeriodLock: {
    findUnique: (args: {
      where: { businessId: string };
      select: { lockedThrough: true };
    }) => Promise<{ lockedThrough: Date } | null>;
  };
};

const keyOf = (d: Date) => d.toISOString().slice(0, 10);

/** `YYYY-MM-DD` of a stored `@db.Date` or a date key. */
function dateKeyOf(value: Date | string): string {
  return typeof value === 'string' ? value.slice(0, 10) : keyOf(value);
}

/** The day the books are closed through, or null when nothing is closed. */
export async function booksLockedThrough(
  db: unknown,
  businessId: string,
): Promise<string | null> {
  const client = db as Partial<LockClient> | null | undefined;
  // A unit-test double without the model: nothing is closed.
  if (typeof client?.ledgerPeriodLock?.findUnique !== 'function') return null;
  const lock = await client.ledgerPeriodLock.findUnique({
    where: { businessId },
    select: { lockedThrough: true },
  });
  return lock ? keyOf(lock.lockedThrough) : null;
}

export function periodClosed(lockedThrough: string, date: string) {
  return new ConflictException({
    code: 'PERIOD_CLOSED',
    message: `The books are closed through ${lockedThrough}. Pick a date after it, or ask the owner to reopen the month.`,
    details: { lockedThrough, date },
  });
}

/** True when `date` (a business-calendar day) is in a closed period. */
export function isInClosedPeriod(
  lockedThrough: string | null,
  date: Date | string,
): boolean {
  return !!lockedThrough && dateKeyOf(date) <= lockedThrough;
}

/**
 * The shared side of the month-close lock (`ledger-close:<business>`,
 * transaction-scoped): a back-office write that checked the lock holds it
 * until it commits, and a close takes the exclusive side, so a close waits
 * for writes in flight and every later write sees the new lock. A client
 * without `$executeRaw` (a unit-test double) is a no-op.
 */
export async function holdBooksOpen(
  db: unknown,
  businessId: string,
): Promise<void> {
  const run = (db as RawClient | null | undefined)?.$executeRaw;
  if (typeof run !== 'function') return;
  await Promise.resolve(
    run.call(
      db,
      Prisma.sql`SELECT pg_advisory_xact_lock_shared(hashtext(${`ledger-close:${businessId}`}))`,
    ),
  );
}

/**
 * Refuse a back-office write dated in a closed period. Pass every date the
 * write touches (the new date and, for an edit or a delete, the old one).
 * Call it inside the document's transaction, so the check and the write
 * hold the shared close lock together (`holdBooksOpen`): a close can't
 * commit between them.
 */
export async function assertBooksOpen(
  db: unknown,
  businessId: string,
  ...dates: Array<Date | string | null | undefined>
): Promise<void> {
  const present = dates.filter((d): d is Date | string => !!d);
  if (!present.length) return;
  await holdBooksOpen(db, businessId);
  const lockedThrough = await booksLockedThrough(db, businessId);
  if (!lockedThrough) return;
  for (const d of present) {
    if (isInClosedPeriod(lockedThrough, d)) {
      throw periodClosed(lockedThrough, dateKeyOf(d));
    }
  }
}
