import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  adminAudit,
  type AdminContext,
  type AdminDeps,
  type UserId,
  type SessionId,
} from './admin-shared';

/** A user's sign-in: reset code, email verification, 2FA and sessions. */
export class AdminUserAccessService {
  constructor(private readonly deps: AdminDeps) {}

  private get prisma() {
    return this.deps.prisma;
  }

  /**
   * Send the user a password-reset code through the email-OTP flow
   * (BE-PA-04, ADM-FR-20). The old route generated a "temporary password"
   * it never stored and returned it to the admin; it never worked.
   * Nothing secret is returned here.
   */
  async adminSendPasswordResetCode(
    userId: UserId,
    ctx: AdminContext,
  ): Promise<{ message: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true },
    });
    if (!user) throw new NotFoundException('User not found');

    const account = await this.prisma.account.findFirst({
      where: { userId, providerId: 'credential' },
      select: { id: true },
    });
    if (!account) {
      throw new BadRequestException(
        'User does not have a password-based account',
      );
    }

    await this.deps.betterAuth.api.requestPasswordResetEmailOTP({
      body: { email: user.email },
    });

    await adminAudit(this.prisma, ctx, {
      action: 'admin.user.send_reset_code',
      targetType: 'user',
      targetId: userId,
    });

    this.deps.logger.log(
      `Admin ${ctx.adminId} sent a reset code to user ${userId}`,
    );
    return { message: 'Reset code sent' };
  }

  async adminForceVerifyEmail(
    userId: UserId,
    ctx: AdminContext,
  ): Promise<{ id: string; emailVerified: boolean }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, emailVerified: true },
    });
    if (!user) throw new NotFoundException('User not found');

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: userId },
        data: { emailVerified: true },
        select: { id: true, emailVerified: true },
      });
      await adminAudit(tx, ctx, {
        action: 'admin.user.force_verify_email',
        targetType: 'user',
        targetId: userId,
        before: { emailVerified: user.emailVerified },
        after: { emailVerified: true },
      });
      return updated;
    });
  }

  async adminDisable2FA(userId: UserId, ctx: AdminContext): Promise<any> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, twoFactorEnabled: true },
    });
    if (!user) throw new NotFoundException('User not found');

    // Delete TwoFactor record and disable on user
    await this.prisma.$transaction(async (tx) => {
      await tx.twoFactor.deleteMany({ where: { userId } });
      await tx.user.update({
        where: { id: userId },
        data: { twoFactorEnabled: false },
      });
      await adminAudit(tx, ctx, {
        action: 'admin.user.disable_2fa',
        targetType: 'user',
        targetId: userId,
        before: { twoFactorEnabled: !!user.twoFactorEnabled },
        after: { twoFactorEnabled: false },
      });
    });

    return { message: '2FA disabled successfully' };
  }

  async adminListUserSessions(userId: UserId): Promise<any[]> {
    const sessions = await this.prisma.session.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    return sessions.map((s) => ({
      id: s.id,
      ipAddress: s.ipAddress,
      userAgent: s.userAgent,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      isCurrent: false, // Can't determine from server side
    }));
  }

  async adminRevokeSession(
    userId: UserId,
    sessionId: SessionId,
    ctx: AdminContext,
  ): Promise<void> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, userId },
      select: { id: true },
    });

    if (!session) throw new NotFoundException('Session not found');

    await this.prisma.$transaction(async (tx) => {
      await tx.session.delete({ where: { id: sessionId } });
      await adminAudit(tx, ctx, {
        action: 'admin.user.revoke_session',
        targetType: 'session',
        targetId: sessionId,
        after: { userId },
      });
    });
  }

  async adminRevokeAllSessions(
    userId: UserId,
    ctx: AdminContext,
  ): Promise<{ count: number }> {
    const result = await this.prisma.$transaction(async (tx) => {
      const deleted = await tx.session.deleteMany({ where: { userId } });
      await adminAudit(tx, ctx, {
        action: 'admin.user.revoke_all_sessions',
        targetType: 'user',
        targetId: userId,
        after: { sessionsRevoked: deleted.count },
      });
      return deleted;
    });

    return { count: result.count };
  }
}
