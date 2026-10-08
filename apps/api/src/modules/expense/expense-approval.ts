import { Prisma } from '@prisma/client';
import {
  EXPENSE_APPROVER_ROLES,
  EXPENSE_STATUSES,
  expensePendingApprover,
  type ExpensePendingApprover,
} from '@ocopus/domain';

/**
 * Who approves an expense (finance-brief D8, amended 2026-10-09):
 *
 * - an owner's (business owner, franchise owner, super admin) expense is
 *   approved as it is added or edited — nobody else would ever approve it;
 * - a manager's waits for an owner, unless the business has no other active
 *   direct approver (owner or manager), in which case it is approved too;
 * - a staff member's (or anyone else's) waits for any manager or owner.
 *
 * Pure, so the create, edit and scheduler paths share one rule.
 */
export interface ApprovalDecision {
  status: typeof EXPENSE_STATUSES.PENDING | typeof EXPENSE_STATUSES.APPROVED;
  pendingApprover: ExpensePendingApprover | null;
  /** True when the author's own role approved it (audited as such). */
  autoApproved: boolean;
}

export function decideApproval(
  role: string | null | undefined,
  otherApprovers: number,
): ApprovalDecision {
  const approver = expensePendingApprover(role);
  if (approver === null || (approver === 'owner' && otherApprovers === 0)) {
    return {
      status: EXPENSE_STATUSES.APPROVED,
      pendingApprover: null,
      autoApproved: true,
    };
  }
  return {
    status: EXPENSE_STATUSES.PENDING,
    pendingApprover: approver,
    autoApproved: false,
  };
}

/** The columns a decision writes; an auto-approval is stamped to the author. */
export function approvalColumns(
  decision: ApprovalDecision,
  authorId: string,
  now: Date,
): Pick<
  Prisma.ExpenseUncheckedCreateInput,
  'status' | 'pendingApprover' | 'approvedBy' | 'approvedAt' | 'rejectionReason'
> {
  return decision.autoApproved
    ? {
        status: decision.status,
        pendingApprover: null,
        approvedBy: authorId,
        approvedAt: now,
        rejectionReason: null,
      }
    : {
        status: decision.status,
        pendingApprover: decision.pendingApprover,
        approvedBy: null,
        approvedAt: null,
        rejectionReason: null,
      };
}

type Db = {
  businessUser: {
    findFirst(args: {
      where: Prisma.BusinessUserWhereInput;
      select: { role: true };
    }): Promise<{ role: string } | null>;
    count(args: { where: Prisma.BusinessUserWhereInput }): Promise<number>;
  };
};

/**
 * The author's role here (a direct, active membership) unless the caller
 * already knows it, and how many other active direct approvers there are.
 */
export async function approvalContext(
  db: Db,
  restaurantId: string,
  authorId: string,
  knownRole?: string | null,
): Promise<{ role: string | null; otherApprovers: number }> {
  const role =
    knownRole ??
    (
      await db.businessUser.findFirst({
        where: { restaurantId, userId: authorId, status: 'active' },
        select: { role: true },
      })
    )?.role ??
    null;
  // Only a manager's decision depends on the count; skip the query otherwise.
  const otherApprovers =
    expensePendingApprover(role) === 'owner'
      ? await db.businessUser.count({
          where: {
            restaurantId,
            status: 'active',
            role: { in: [...EXPENSE_APPROVER_ROLES] },
            userId: { not: authorId },
          },
        })
      : 1;
  return { role, otherApprovers };
}
