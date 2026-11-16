import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  isSameOwner,
  JOINED_AT_CREATION_MS,
  recordFranchiseAudit,
  showsHistoryBeforeJoin,
  writeHistoryChoice,
} from 'src/lib/franchise';

/**
 * ML-1 outlet side: the owner's "Show history from before this store joined"
 * (Settings › Brand). Only the franchise owner's own outlet has the choice;
 * a franchisee's outlet is always clipped at its join (PD-23).
 */

/** The `HQ_NEVER_SEES` key the choice moves into `hqSees`. */
export const HISTORY_KEY = 'history_before_joining';

export interface OutletHistoryFacts {
  franchiseId: string | null;
  ownerId: string;
  franchiseOwnerId: string | null | undefined;
  createdAt: Date;
  joinedAt: Date | null;
  visibleFrom: Date | null;
}

export interface OutletHistoryView {
  /** HQ reads the outlet from its first day, not from its join. */
  showHistory: boolean;
  /** The owner may change `showHistory` (their own store, with a past). */
  historyChangeable: boolean;
}

/** What Settings › Brand shows about HQ's window at this outlet. */
export function outletHistoryView(f: OutletHistoryFacts): OutletHistoryView {
  const own = !!f.franchiseId && isSameOwner(f.ownerId, f.franchiseOwnerId);
  const hadPast =
    !!f.joinedAt &&
    f.joinedAt.getTime() - f.createdAt.getTime() > JOINED_AT_CREATION_MS;
  return {
    showHistory: own && showsHistoryBeforeJoin(f.visibleFrom, f.createdAt),
    historyChangeable: own && hadPast,
  };
}

/** `hqSees` / `hqNeverSees` with the history line on the right side. */
export function withHistoryLine(
  sees: readonly string[],
  neverSees: readonly string[],
  showHistory: boolean,
): { hqSees: string[]; hqNeverSees: string[] } {
  if (!showHistory) return { hqSees: [...sees], hqNeverSees: [...neverSees] };
  return {
    hqSees: [...sees, HISTORY_KEY],
    hqNeverSees: neverSees.filter((k) => k !== HISTORY_KEY),
  };
}

export const historyFixed = () =>
  new ConflictException({
    code: 'OUTLET_HISTORY_FIXED',
    message:
      "Only the brand owner's own business can show HQ its history from before it joined.",
  });

/**
 * Saves the choice and audits it on both sides, in the caller's
 * transaction. The UPDATE itself requires the caller to own the outlet and
 * the franchise, so a franchisee (or an outlet sold meanwhile) is refused
 * with `OUTLET_HISTORY_FIXED`, never widened.
 */
export async function saveHistoryChoiceInTx(
  tx: Prisma.TransactionClient,
  input: {
    businessId: string;
    franchiseId: string;
    userId: string;
    show: boolean;
    was: boolean;
  },
): Promise<void> {
  const { businessId, franchiseId, userId, show, was } = input;
  const moved = await writeHistoryChoice(tx, {
    businessId,
    franchiseId,
    ownerId: userId,
    show,
  });
  if (moved !== 1) throw historyFixed();
  await recordFranchiseAudit(tx, {
    franchiseId,
    actorUserId: userId,
    action: 'franchise.outlet_history_changed',
    targetType: 'outlet',
    targetId: businessId,
    businessId,
    details: { from: was, to: show },
  });
  await tx.auditLog.create({
    data: {
      businessId,
      userId,
      action: 'franchise.history_changed',
      resource: 'business',
      resourceId: businessId,
      details: { franchiseId, from: was, to: show },
    },
    select: { id: true },
  });
}
