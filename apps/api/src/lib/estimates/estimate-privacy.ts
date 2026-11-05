import type { Prisma } from '@prisma/client';
import { openText } from 'src/lib/crypto/contact-seal';

type EstimateTx = Pick<Prisma.TransactionClient, 'estimate'>;

/**
 * Which estimates: one or several customers' (a guest erase), or every
 * estimate of the businesses (offboarding). Always scoped by business.
 */
export type EstimateScope =
  | { businessId: string; customerId: string | { in: string[] } }
  | { businessId: { in: string[] } };

/**
 * RX-70 erase: the notes on the person's estimates (sealed free text that
 * may name them) and the public links go. With a business scope
 * (offboarding) the walk-in names go too. The estimate (number, lines,
 * totals, the order it became) stays as a business record; the customer
 * is anonymised in place, so the name it shows goes with them.
 */
export async function eraseEstimateDetails(
  tx: EstimateTx,
  scope: EstimateScope,
): Promise<void> {
  const everyone = !('customerId' in scope);
  await tx.estimate.updateMany({
    where: scope,
    data: {
      notes: null,
      shareTokenHash: null,
      shareExpiresAt: null,
      ...(everyone && { walkInName: null }),
    },
  });
}

/** RX-70 merge: the duplicate's estimates follow it. */
export async function moveEstimates(
  tx: EstimateTx,
  businessId: string,
  move: { from: string; to: string },
): Promise<void> {
  await tx.estimate.updateMany({
    where: { businessId, customerId: move.from },
    data: { customerId: move.to },
  });
}

/** RX-70 DSR export: the customer's estimates (notes opened). */
export async function exportEstimates(
  prisma: Pick<Prisma.TransactionClient, 'estimate'>,
  businessId: string,
  customerId: string,
): Promise<{ estimates: Array<Record<string, unknown>> }> {
  const rows = await prisma.estimate.findMany({
    where: { businessId, customerId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      number: true,
      status: true,
      issuedOn: true,
      validUntil: true,
      currency: true,
      total: true,
      notes: true,
      pricing: true,
      convertedOrderId: true,
      createdAt: true,
    },
  });
  return {
    estimates: rows.map((r) => ({
      number: r.number,
      status: r.status,
      issuedOn: r.issuedOn.toISOString().slice(0, 10),
      validUntil: r.validUntil.toISOString().slice(0, 10),
      currency: r.currency,
      total: Number(r.total).toFixed(2),
      lines: (
        (
          r.pricing as {
            lines?: Array<{ name: string; quantity: number; amount: string }>;
          } | null
        )?.lines ?? []
      ).map((l) => ({ name: l.name, quantity: l.quantity, amount: l.amount })),
      notes: openText(r.notes),
      orderId: r.convertedOrderId,
      createdAt: r.createdAt,
    })),
  };
}
