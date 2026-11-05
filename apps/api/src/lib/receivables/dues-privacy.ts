import type { Prisma } from '@prisma/client';

type Tx = Pick<
  Prisma.TransactionClient,
  'customerStatementLink' | 'receivableReminder'
>;

/**
 * Which customers: one, several, or (offboarding) every guest of the
 * businesses. Always scoped by business.
 */
type CustomerScope = {
  businessId: string | { in: string[] };
  customerId?: string | { in: string[] };
};

/**
 * RX-69: a customer's live statement links stop answering (erased, merged).
 * The reminder log stays: ids, channels and amounts only.
 */
export async function revokeStatementLinks(
  tx: Pick<Prisma.TransactionClient, 'customerStatementLink'>,
  scope: CustomerScope,
  reason: 'erased' | 'merged',
): Promise<void> {
  await tx.customerStatementLink.updateMany({
    where: { ...scope, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
}

/** RX-69 merge: the duplicate's reminder log follows it; its links stop. */
export async function moveDuesReminders(
  tx: Tx,
  businessId: string,
  move: { from: string; to: string },
): Promise<void> {
  await tx.receivableReminder.updateMany({
    where: { businessId, customerId: move.from },
    data: { customerId: move.to },
  });
  await revokeStatementLinks(
    tx,
    { businessId, customerId: move.from },
    'merged',
  );
}

const money = (v: { toFixed: (n: number) => string }) => Number(v.toFixed(2));

/**
 * RX-69 guest export: the dues reminders sent to the customer (when, how,
 * the balance then) and their statement links (dates and opens; never the
 * token's hash).
 */
export async function exportDuesReminders(
  db: Pick<
    Prisma.TransactionClient,
    'customerStatementLink' | 'receivableReminder'
  >,
  businessId: string,
  customerId: string,
) {
  const where = { businessId, customerId };
  const orderBy = [{ createdAt: 'asc' as const }, { id: 'asc' as const }];
  const [statementLinks, reminders] = await Promise.all([
    db.customerStatementLink.findMany({
      where,
      orderBy,
      select: {
        createdAt: true,
        expiresAt: true,
        revokedAt: true,
        lastOpenedAt: true,
        openCount: true,
      },
    }),
    db.receivableReminder.findMany({
      where,
      orderBy,
      select: {
        trigger: true,
        status: true,
        channels: true,
        balance: true,
        overdue: true,
        currency: true,
        createdAt: true,
      },
    }),
  ]);
  return {
    statementLinks,
    duesReminders: reminders.map((d) => ({
      ...d,
      balance: money(d.balance),
      overdue: money(d.overdue),
    })),
  };
}
