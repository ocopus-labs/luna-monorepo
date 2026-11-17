import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  historyFloor,
  isSameOwner,
  JOINED_AT_CREATION_MS,
  recordFranchiseAudit,
  showsHistoryBeforeJoin,
  writeHistoryChoice,
} from 'src/lib/franchise';

/**
 * ML-1 outlet side: the owner's "Show history from before this store joined"
 * (Settings › Brand). Only the franchise owner's own outlet has the choice,
 * and only back to its current owner's time (`historyFloor`); a franchisee's
 * outlet is always clipped at its join (PD-23).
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
  ownerSince: true,
  franchise: {
    select: { id: true, name: true, logo: true, status: true, ownerId: true },
  },
} as const;

export interface OutletHistoryFacts {
  franchiseId: string | null;
  ownerId: string;
  franchiseOwnerId: string | null | undefined;
  createdAt: Date;
  ownerSince: Date | null;
  joinedAt: Date | null;
  visibleFrom: Date | null;
}

export interface OutletHistoryView {
  /** HQ reads the outlet from its first day, not from its join. */
  showHistory: boolean;
  /** The owner may change `showHistory` (their own store, with a past). */
  historyChangeable: boolean;
}

/**
 * What Settings › Brand shows about HQ's window at this outlet. The choice
 * exists only when the current owner had the business well before it joined
 * (a business bought after it joined has nothing of theirs to show).
 */
export function outletHistoryView(f: OutletHistoryFacts): OutletHistoryView {
  const own = !!f.franchiseId && isSameOwner(f.ownerId, f.franchiseOwnerId);
  const hadPast =
    !!f.joinedAt &&
    f.joinedAt.getTime() - historyFloor(f).getTime() > JOINED_AT_CREATION_MS;
  return {
    showHistory: own && showsHistoryBeforeJoin(f.visibleFrom, f.joinedAt),
    historyChangeable: own && hadPast,
  };
}

/**
 * The consent lists before a join or a transfer: what HQ reads from the
 * join on (plus day-to-day running when it gets manager access) and what it
 * never gets. History from before the join is never part of a consent: a
 * business joining by code starts with it off (even the brand owner's), and
 * one the brand owner buys is read only from the purchase.
 */
export function consentLists(hqAccess: string | null): {
  hqSees: string[];
  hqNeverSees: string[];
} {
  const sees: string[] = [...HQ_SEES];
  if (hqAccess === 'manager') sees.push(HQ_MANAGER_EXTRA);
  return { hqSees: sees, hqNeverSees: [...HQ_NEVER_SEES] };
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
export function outletHqView(b: OutletBrandRow): OutletHistoryView & {
  hqSees: string[];
  hqNeverSees: string[];
} {
  const history = outletHistoryView({
    franchiseId: b.franchiseId,
    ownerId: b.ownerId,
    franchiseOwnerId: b.franchise?.ownerId,
    createdAt: b.createdAt,
    ownerSince: b.ownerSince,
    joinedAt: b.franchiseJoinedAt,
    visibleFrom: b.franchiseVisibleFrom,
  });
  if (!b.franchiseId) return { hqSees: [], hqNeverSees: [], ...history };
  const lists = consentLists(b.hqAccess);
  return {
    ...withHistoryLine(lists.hqSees, lists.hqNeverSees, history.showHistory),
    ...history,
  };
}

/** The `OUTLET_BRAND_SELECT` fields `outletHqView` reads. */
export interface OutletBrandRow {
  franchiseId: string | null;
  hqAccess: string | null;
  ownerId: string;
  createdAt: Date;
  ownerSince: Date | null;
  franchiseJoinedAt: Date | null;
  franchiseVisibleFrom: Date | null;
  franchise: { ownerId: string } | null;
}

export const historyFixed = () =>
  new ConflictException({
    code: 'OUTLET_HISTORY_FIXED',
    message:
      "Only the brand owner's own business can show HQ its history from before it joined.",
  });

/** The outlet's history view, read in the transaction; refused unless changeable. */
async function changeableHistoryInTx(
  tx: Prisma.TransactionClient,
  businessId: string,
  franchiseId: string,
): Promise<OutletHistoryView> {
  const row = await tx.business.findUnique({
    where: { id: businessId },
    select: OUTLET_BRAND_SELECT,
  });
  const view = row?.franchiseId === franchiseId ? outletHqView(row) : null;
  if (!view?.historyChangeable) throw historyFixed();
  return view;
}

/**
 * Saves the choice and audits it on both sides, in the caller's
 * transaction. The current value is read here, inside the transaction, so
 * the audit's `from` is what the write replaced; an unchanged value writes
 * nothing (false). Refused with `OUTLET_HISTORY_FIXED` unless the outlet is
 * still the brand owner's own business with a past (the UPDATE re-checks the
 * ownership of outlet and brand too, so a concurrent transfer can't widen).
 */
export async function saveHistoryChoiceInTx(
  tx: Prisma.TransactionClient,
  input: {
    businessId: string;
    franchiseId: string;
    userId: string;
    show: boolean;
  },
): Promise<boolean> {
  const { businessId, franchiseId, userId, show } = input;
  const current = await changeableHistoryInTx(tx, businessId, franchiseId);
  if (current.showHistory === show) return false;
  const moved = await writeHistoryChoice(tx, {
    businessId,
    franchiseId,
    ownerId: userId,
    show,
  });
  if (moved !== 1) throw historyFixed();
  const change = { from: current.showHistory, to: show };
  await recordFranchiseAudit(tx, {
    franchiseId,
    actorUserId: userId,
    action: 'franchise.outlet_history_changed',
    targetType: 'outlet',
    targetId: businessId,
    businessId,
    details: change,
  });
  await tx.auditLog.create({
    data: {
      businessId,
      userId,
      action: 'franchise.history_changed',
      resource: 'business',
      resourceId: businessId,
      details: { franchiseId, ...change },
    },
    select: { id: true },
  });
  return true;
}
