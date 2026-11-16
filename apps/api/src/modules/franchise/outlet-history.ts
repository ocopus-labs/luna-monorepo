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

/**
 * What HQ reads at an outlet, from its join on (franchise-plan §2.2 step 3),
 * and what it never gets. Shown on every consent screen as message keys'
 * suffixes; the web renders the words. ML-1: the brand owner's own business
 * also shows HQ its history from before the join (`HISTORY_KEY` moves).
 */
export const HQ_SEES = ['sales', 'menu', 'activity'] as const;
export const HQ_NEVER_SEES = [
  'guests',
  'history_before_joining',
  'payment_credentials',
  'billing',
  'owner_actions',
] as const;
/** With `hq_access = manager` HQ also runs the outlet day to day. */
export const HQ_MANAGER_EXTRA = 'day_to_day' as const;

/** The `HQ_NEVER_SEES` key the choice moves into `hqSees`. */
export const HISTORY_KEY = 'history_before_joining';

/** What Settings › Brand reads of the outlet's business row. */
export const OUTLET_BRAND_SELECT = {
  ownerId: true,
  franchiseId: true,
  franchiseRelation: true,
  hqAccess: true,
  franchiseJoinedAt: true,
  franchiseVisibleFrom: true,
  createdAt: true,
  franchise: {
    select: { id: true, name: true, logo: true, status: true, ownerId: true },
  },
} as const;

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

/**
 * Settings › Brand's view of HQ at this outlet: what it sees and never
 * sees (nothing outside a brand), and the owner's history choice.
 */
export function outletHqView(b: {
  franchiseId: string | null;
  hqAccess: string | null;
  ownerId: string;
  createdAt: Date;
  franchiseJoinedAt: Date | null;
  franchiseVisibleFrom: Date | null;
  franchise: { ownerId: string } | null;
}): OutletHistoryView & { hqSees: string[]; hqNeverSees: string[] } {
  const history = outletHistoryView({
    franchiseId: b.franchiseId,
    ownerId: b.ownerId,
    franchiseOwnerId: b.franchise?.ownerId,
    createdAt: b.createdAt,
    joinedAt: b.franchiseJoinedAt,
    visibleFrom: b.franchiseVisibleFrom,
  });
  if (!b.franchiseId) return { hqSees: [], hqNeverSees: [], ...history };
  const sees: string[] = [...HQ_SEES];
  if (b.hqAccess === 'manager') sees.push(HQ_MANAGER_EXTRA);
  return {
    ...withHistoryLine(sees, HQ_NEVER_SEES, history.showHistory),
    ...history,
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
