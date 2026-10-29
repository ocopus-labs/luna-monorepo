// CH-7: a merge's two orders, locked and read fresh, and the offline replay
// of a merge already in effect.
import type { BusinessId } from '@ocopus/domain';
import { NotFoundException } from '@nestjs/common';
import { lockOrderForPayment } from 'src/lib/payments';
import type {
  LockedOrder,
  MergeOrdersInput,
  MergePair,
  Tx,
} from '../interfaces/order-table-ops.interface';

/** How many merges deep a replay follows the source's `mergedIntoOrderId`. */
const MERGE_CHAIN_HOPS = 5;

interface MergeLink {
  status: string;
  mergedIntoOrderId: string | null;
}

/**
 * Lock both orders, in a stable order so two opposite merges can't
 * deadlock, then read them fresh.
 */
export async function lockMergePair(
  tx: Tx,
  input: MergeOrdersInput,
): Promise<MergePair> {
  const businessId = input.actor.businessId;
  const { targetOrderId } = input;
  const sourceOrderId = input.dto.sourceOrderId;
  for (const id of [targetOrderId, sourceOrderId].sort()) {
    await lockOrderForPayment(tx, id, businessId);
  }
  const [target, source] = await Promise.all([
    tx.order.findFirst({
      where: { id: targetOrderId, businessId, deletedAt: null },
    }),
    tx.order.findFirst({
      where: { id: sourceOrderId, businessId, deletedAt: null },
    }),
  ]);
  if (!target) throw new NotFoundException('Target order not found');
  if (!source) throw new NotFoundException('Source order not found');
  return { target, source };
}

/** A source an earlier merge already cancelled into some order. */
function mergedAway(
  input: MergeOrdersInput,
  source: LockedOrder,
): string | null {
  if (!input.offline || source.status !== 'cancelled') return null;
  return source.mergedIntoOrderId;
}

/** The next order a merged order went into, or null at a live order. */
async function nextMergeHop(
  tx: Tx,
  businessId: BusinessId,
  into: string,
): Promise<string | null> {
  const next: MergeLink | null = await tx.order.findFirst({
    where: { id: into, businessId },
    select: { status: true, mergedIntoOrderId: true },
  });
  return next?.status === 'cancelled' ? next.mergedIntoOrderId : null;
}

/**
 * LAN-02: the source was already merged into this target (online, by
 * another copy, or into an order since merged into this one): the same end
 * state, so the replay is a no-op and its command commits now.
 */
export async function mergeAlreadyApplied(
  tx: Tx,
  input: MergeOrdersInput,
  source: LockedOrder,
): Promise<boolean> {
  const { targetOrderId, offline } = input;
  let into = mergedAway(input, source);
  if (!into || !offline) return false;
  for (let hop = 0; hop < MERGE_CHAIN_HOPS && into; hop++) {
    if (into === targetOrderId) break;
    into = await nextMergeHop(tx, input.actor.businessId, into);
  }
  if (into !== targetOrderId) return false;
  offline.noop = true;
  await offline.commit(tx, { orderId: targetOrderId });
  return true;
}
