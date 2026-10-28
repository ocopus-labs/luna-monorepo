import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { GATEWAY_BILLED_WHERE, LIVE_STATUSES } from 'src/lib/billing';
import type { PrismaService } from 'src/modules/prisma';
import type { UserId } from './admin-shared';

/** A live gateway-billed plan this user pays for and hasn't cancelled. */
function payingWhere(userId: UserId): Prisma.SubscriptionWhereInput {
  return {
    billingUserId: userId,
    source: GATEWAY_BILLED_WHERE,
    status: { in: [...LIVE_STATUSES] },
    cancelAtPeriodEnd: false,
  };
}

function blockedMessage(ownedBusinesses: number): string {
  return ownedBusinesses > 0
    ? 'This user owns businesses. Transfer them first.'
    : 'This user pays for a plan. Cancel it at period end first.';
}

/**
 * The checks before an admin delete (BE-PA-24): the user exists, isn't a
 * super admin, owns no business and pays for no live plan
 * (`USER_DELETE_BLOCKED`). Returns the user's role.
 */
export async function assertUserDeletable(
  prisma: PrismaService,
  userId: UserId,
): Promise<{ role: string | null }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      role: true,
      _count: { select: { ownedRestaurants: true } },
    },
  });

  if (!user) throw new NotFoundException('User not found');

  if (user.role === 'super_admin') {
    throw new ForbiddenException('Cannot delete a super admin account');
  }

  const paying = await prisma.subscription.count({
    where: payingWhere(userId),
  });
  const owned = user._count.ownedRestaurants;
  if (owned > 0 || paying > 0) {
    throw new ConflictException({
      code: 'USER_DELETE_BLOCKED',
      message: blockedMessage(owned),
      details: {
        ownedBusinesses: owned,
        paidSubscriptions: paying,
      },
    });
  }
  return user;
}

/**
 * Re-checked inside the transaction: a checkout or business created since
 * the first check must still block the delete.
 */
async function recheckDeletable(tx: Prisma.TransactionClient, userId: UserId) {
  const [owns, pays] = await Promise.all([
    tx.business.count({ where: { ownerId: userId } }),
    tx.subscription.count({ where: payingWhere(userId) }),
  ]);
  if (owns > 0 || pays > 0) {
    throw new ConflictException({
      code: 'USER_DELETE_BLOCKED',
      message: 'This user now owns a business or pays for a plan.',
      details: { ownedBusinesses: owns, paidSubscriptions: pays },
    });
  }
}

/**
 * Invitations to the address are cancelled and redacted before the email is
 * overwritten, and pending verifications for it go.
 */
async function redactInvitations(
  tx: Prisma.TransactionClient,
  userId: UserId,
  placeholder: string,
) {
  const current = await tx.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  if (!current) return;
  const invited = current.email.trim().toLowerCase();
  await tx.teamInvitation.updateMany({
    where: { email: invited, status: 'pending' },
    data: { status: 'cancelled', cancelledAt: new Date() },
  });
  await tx.teamInvitation.updateMany({
    where: { OR: [{ email: invited }, { acceptedByUserId: userId }] },
    data: { email: placeholder, message: null },
  });
  await tx.verification.deleteMany({
    where: { identifier: { contains: invited } },
  });
}

/** API keys, push tokens, franchise membership and sign-in go. */
async function revokeAccess(tx: Prisma.TransactionClient, userId: UserId) {
  await tx.apiKey.updateMany({
    where: { userId },
    data: { isActive: false },
  });
  await tx.deviceToken.deleteMany({ where: { userId } });
  await tx.franchiseUser.deleteMany({ where: { userId } });
  await tx.session.deleteMany({ where: { userId } });
  await tx.twoFactor.deleteMany({ where: { userId } });
  await tx.account.deleteMany({ where: { userId } });
  await tx.businessUser.deleteMany({ where: { userId } });
}

/**
 * The anonymisation of an admin delete, inside its transaction. The same
 * steps as the DSR erasure (auth/anonymization.service.ts): the row stays as
 * an id with a placeholder email, so orders, audit rows and billing history
 * that point at it stay intact.
 */
export async function anonymiseUserInTx(
  tx: Prisma.TransactionClient,
  userId: UserId,
) {
  await recheckDeletable(tx, userId);
  const placeholder = `deleted+${userId}@deleted.invalid`;
  await redactInvitations(tx, userId, placeholder);
  await revokeAccess(tx, userId);
  await tx.user.update({
    where: { id: userId },
    data: {
      email: placeholder,
      name: null,
      image: null,
      emailVerified: false,
      twoFactorEnabled: false,
      banned: true,
      banReason: 'Account deleted by platform admin',
      banExpires: null,
      preferences: Prisma.DbNull,
      dodoCustomerId: null,
      deletionRequestedAt: new Date(),
    },
  });
}
