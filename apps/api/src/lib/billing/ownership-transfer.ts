import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { TEAM_MEMBER_REMOVED } from '@ocopus/domain';
import { emitMemberChanged } from 'src/lib/events/member.events';
import {
  invalidateBusinessAccess,
  type AccessCache,
} from 'src/lib/common/utils/access-cache.util';
import type { PrismaService } from 'src/modules/prisma';
// Not the `src/lib/franchise` barrel: its hq-scope imports this folder.
import { restampVisibleFrom } from 'src/lib/franchise/visible-from';
import { LIVE_STATUSES } from './entitlement';
import { isDodoRow, isRazorpayRow } from './gateway-billed';

/**
 * Moving a business to a new owner (BE-PA-25 admin path; RX-35 self-serve
 * franchise transfer, franchise-plan §2.2 step 6). One implementation, so the
 * §3.6 billing rule and the membership rewrite can't drift between them:
 *
 * 1. The new owner must be an existing account, not banned, not being
 *    deleted, and not already the owner (`NEW_OWNER_INVALID`).
 * 2. Billing first (§3.6): a business paid by AutoPay from the old owner is
 *    refused (`BILLING_CHANGE_UNAVAILABLE`, the mandate can't be cancelled at
 *    period end and undone); a Dodo plan the old owner pays is set to cancel
 *    at period end *before* anything moves (`BILLING_PROVIDER_ERROR` if Dodo
 *    refuses: nothing transferred).
 * 3. One transaction: `businesses.owner_id`, the new owner's member row
 *    (owner, full role), the previous owner demoted to manager or removed
 *    (`previousOwner`), the tenant audit row, the caller's `inTx` (its
 *    own audit rows, franchise columns), then HQ's history window re-set by
 *    the new ownership (ML-1 `restampVisibleFrom`).
 * 4. After commit: access caches of every member (and the franchise's)
 *    dropped, both people's devices told, and the trial/plan follow-up
 *    (`handleOwnershipTransfer`, which never calls Dodo again here).
 */

/** The slice of the Dodo gateway the transfer needs. */
export interface OwnershipTransferGateway {
  setCancelAtPeriodEnd(
    subscriptionId: string,
    value: boolean,
  ): Promise<unknown>;
}

export interface OwnershipTransferDeps {
  prisma: PrismaService;
  gateway?: OwnershipTransferGateway | null;
  cache?: AccessCache;
  events?: { emit(event: string, payload: unknown): unknown };
  subscriptions: {
    handleOwnershipTransfer(
      businessId: string,
      newOwnerId: string,
    ): Promise<void>;
  };
  logger?: Logger;
}

export interface OwnershipTransferInput {
  businessId: string;
  newOwnerId: string;
  /** What the previous owner keeps: a manager seat (admin default) or nothing. */
  previousOwner: 'manager' | 'remove';
  /** The tenant `audit_logs` row on the business (ids only in `details`). */
  tenantAudit: {
    userId: string;
    action: string;
    details?: Record<string, unknown>;
    ipAddress?: string | null;
    userAgent?: string | null;
  };
  /** Extra writes that must commit with the transfer. */
  inTx?: (
    tx: Prisma.TransactionClient,
    ctx: { previousOwnerId: string; oldPayerCancelScheduled: boolean },
  ) => Promise<void>;
  /** Franchises whose members' cached access must go too (left or joined). */
  franchiseIds?: Array<string | null | undefined>;
}

export interface OwnershipTransferResult {
  previousOwnerId: string;
  newOwnerId: string;
  oldPayerCancelScheduled: boolean;
}

/**
 * The caller's `inTx`, then (ML-1) HQ's history window re-set by the new
 * ownership in the same commit: an outlet the franchise owner no longer owns
 * is clipped at its join again; one it now owns reads from its first day. A
 * no-op outside a franchise. After `inTx`, which may move franchise columns.
 */
async function callerWritesThenWindow(
  tx: Prisma.TransactionClient,
  input: OwnershipTransferInput,
  previousOwnerId: string,
  oldPayerCancelScheduled: boolean,
): Promise<void> {
  await input.inTx?.(tx, { previousOwnerId, oldPayerCancelScheduled });
  await restampVisibleFrom(tx, [input.businessId]);
}

export async function transferBusinessOwnership(
  deps: OwnershipTransferDeps,
  input: OwnershipTransferInput,
): Promise<OwnershipTransferResult> {
  const { prisma } = deps;
  const { businessId, newOwnerId } = input;

  const business = await prisma.business.findUnique({
    where: { id: businessId },
    select: { id: true, ownerId: true },
  });
  if (!business) throw new NotFoundException('Business not found');

  const newOwner = newOwnerId
    ? await prisma.user.findUnique({
        where: { id: newOwnerId },
        select: {
          id: true,
          banned: true,
          deletionRequestedAt: true,
          role: true,
        },
      })
    : null;
  if (
    !newOwner ||
    newOwner.banned ||
    newOwner.deletionRequestedAt ||
    newOwner.id === business.ownerId
  ) {
    throw new BadRequestException({
      code: 'NEW_OWNER_INVALID',
      message:
        newOwner && newOwner.id === business.ownerId
          ? 'That account already owns this business.'
          : 'The new owner must be an existing, active account that is not banned or being deleted.',
    });
  }

  const previousOwnerId = business.ownerId;

  // §3.6, Dodo first: the old payer's paid plan is set to cancel at period
  // end before anything moves. If Dodo refuses, nothing is transferred, so
  // the old owner is never left paying for a business they don't own.
  const live = await prisma.subscription.findFirst({
    where: { businessId, status: { in: [...LIVE_STATUSES] } },
    select: {
      id: true,
      source: true,
      dodoSubscriptionId: true,
      razorpaySubscriptionId: true,
      billingUserId: true,
      cancelAtPeriodEnd: true,
    },
  });
  if (
    isRazorpayRow(live) &&
    live.billingUserId !== newOwnerId &&
    !live.cancelAtPeriodEnd
  ) {
    // An AutoPay mandate can't be cancelled at period end and undone like
    // Dodo's; the deferred cancel is phase C (BE-RZP-12). Never leave the
    // old owner paying for a business they no longer own.
    throw new ConflictException({
      code: 'BILLING_CHANGE_UNAVAILABLE',
      message:
        "This business pays by AutoPay from the current owner's account. Cancel that plan first (support can do it), then transfer.",
      details: { gateway: 'razorpay' },
    });
  }
  const cancelOldPayer =
    isDodoRow(live) &&
    live.billingUserId !== newOwnerId &&
    !live.cancelAtPeriodEnd;
  if (cancelOldPayer) {
    try {
      if (!deps.gateway) throw new Error('no billing gateway');
      await deps.gateway.setCancelAtPeriodEnd(live.dodoSubscriptionId, true);
    } catch {
      throw new BadGatewayException({
        code: 'BILLING_PROVIDER_ERROR',
        message:
          "Dodo didn't accept cancelling the previous owner's plan. Nothing was transferred; try again in a minute.",
      });
    }
  }

  try {
    await prisma.$transaction(async (tx) => {
      if (cancelOldPayer) {
        await tx.subscription.update({
          where: { id: live.id },
          data: { cancelAtPeriodEnd: true },
        });
      }
      // Conditional on the owner read above: a concurrent transfer (admin or
      // self-serve) can't be overwritten by a stale one.
      const moved = await tx.business.updateMany({
        where: { id: businessId, ownerId: previousOwnerId },
        // ML-1: HQ never reads the new owner's own outlet before this.
        data: { ownerId: newOwnerId, ownerSince: new Date() },
      });
      if (moved.count !== 1) {
        throw new ConflictException({
          code: 'NEW_OWNER_INVALID',
          message:
            'The business changed owner meanwhile. Nothing was transferred.',
        });
      }

      // The new owner's member row, owner role. `permissions: []`: an owner
      // holds their full role; a list left over from a previous role (e.g.
      // staff) must not cap them (M2).
      await tx.businessUser.upsert({
        where: { businessId_userId: { userId: newOwnerId, businessId } },
        create: {
          userId: newOwnerId,
          businessId,
          role: 'restaurant_owner',
          status: 'active',
          permissions: [],
        },
        update: {
          role: 'restaurant_owner',
          status: 'active',
          permissions: [],
        },
      });

      if (previousOwnerId && previousOwnerId !== newOwnerId) {
        // Owner permissions never survive the demotion; [] is the manager
        // role defaults. `remove` (RX-35, the new owner's choice) also takes
        // the seat away, the way the team screen removes a member.
        const now = new Date();
        await tx.businessUser.updateMany({
          where: { userId: previousOwnerId, businessId },
          data: {
            role: 'manager',
            permissions: [],
            roleChangedAt: now,
            previousRole: 'restaurant_owner',
            ...(input.previousOwner === 'remove'
              ? {
                  status: TEAM_MEMBER_REMOVED,
                  removedAt: now,
                  deactivatedAt: now,
                }
              : {}),
          },
        });
      }

      await tx.auditLog.create({
        data: {
          businessId,
          userId: input.tenantAudit.userId,
          action: input.tenantAudit.action,
          resource: 'business',
          resourceId: businessId,
          details: {
            previousOwnerId,
            newOwnerId,
            ...(input.tenantAudit.details ?? {}),
          } as object,
          ipAddress: input.tenantAudit.ipAddress || null,
          userAgent: input.tenantAudit.userAgent || null,
        },
      });
      await callerWritesThenWindow(tx, input, previousOwnerId, cancelOldPayer);
      // RX-35: any other transfer the previous owner started can never be
      // accepted once the business has another owner (after `inTx`, which
      // consumes the one being accepted).
      await tx.franchiseInvite.updateMany({
        where: { businessId, kind: 'transfer', status: 'pending' },
        data: { status: 'revoked' },
      });
    });
  } catch (err) {
    // Nothing moved: undo the Dodo cancel we scheduled above, so Dodo and
    // the database agree the old owner's plan keeps renewing.
    if (cancelOldPayer && live?.dodoSubscriptionId && deps.gateway) {
      await deps.gateway
        .setCancelAtPeriodEnd(live.dodoSubscriptionId, false)
        .catch(() =>
          deps.logger?.error(
            `Ownership transfer of ${businessId} failed after its Dodo cancel was scheduled; undoing it failed too (subscription ${live.id})`,
          ),
        );
    }
    throw err;
  }

  await invalidateBusinessAccess(deps.cache, prisma, businessId, {
    franchiseIds: input.franchiseIds,
  });
  // Both members' roles moved (BE-READ-05): their devices drop the saved
  // copy of this business now instead of on the next reconcile.
  emitMemberChanged(deps.events, newOwnerId, businessId);
  if (previousOwnerId && previousOwnerId !== newOwnerId) {
    emitMemberChanged(
      deps.events,
      previousOwnerId,
      businessId,
      input.previousOwner === 'remove',
    );
  }

  // Committed; the rest is local (a trial ends with the transfer; the Dodo
  // cancel is already done above, so this never calls Dodo again).
  try {
    await deps.subscriptions.handleOwnershipTransfer(businessId, newOwnerId);
  } catch (err) {
    deps.logger?.warn(
      `Ownership transfer of ${businessId}: billing follow-up failed (${err instanceof Error ? err.name : 'error'})`,
    );
  }
  return {
    previousOwnerId,
    newOwnerId,
    oldPayerCancelScheduled: cancelOldPayer,
  };
}
