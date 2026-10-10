import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import type { CookieOptions } from 'express';
import { randomBytes, randomUUID } from 'crypto';
import type { AuthConfig } from 'src/lib/auth/auth.config';
import { assertStepUp } from 'src/lib/auth/step-up';
import {
  signSessionToken,
  verifySessionCookie,
} from 'src/lib/auth/session-cookie';
import { writePlatformAudit, PLATFORM_TIME_ZONE } from 'src/lib/billing';
import { invalidateUserAccess } from 'src/lib/common';
import { primaryFrontendUrl } from 'src/lib/common/utils';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { BillingNoticeService } from 'src/modules/subscription';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject } from '@nestjs/common';
import type { Cache } from 'cache-manager';
import type { AdminContext } from './admin.service';

export const IMPERSONATION_DEFAULT_MINUTES = 30;
export const IMPERSONATION_MAX_MINUTES = 60;
/** The admin's own signed session cookie, kept while impersonating. */
export const ADMIN_SESSION_COOKIE = 'admin_session_token';

export interface StartImpersonationInput {
  reason: string;
  mode: 'read' | 'write';
  durationMinutes?: number;
}

export interface SessionCookieConfig {
  name: string;
  secret: string;
  options: CookieOptions;
}

const fmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: PLATFORM_TIME_ZONE,
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

/**
 * Support access, rebuilt (platform-admin brief §9, D16, BE-PA-23).
 *
 * - Start: reason required, read-only by default, write mode needs step-up,
 *   30 minutes (max 60). The target must not be a super admin, banned,
 *   pending deletion or the admin. One open session per admin (partial
 *   unique index). The target's Better Auth session carries
 *   `impersonatedBy`, so `ImpersonationGuard` can tell; the cookie is signed
 *   the way Better Auth signs it. The target is emailed (templated, through
 *   `BillingNoticeService`, so `MAIL_DELIVERY=off` suppresses it and a retry
 *   never sends twice) and sees the session on their Security page.
 * - Stop: authenticated by the support session itself, plus the admin's own
 *   signed cookie as proof; re-checks the admin is still a super admin with
 *   an unexpired session before restoring it. The row is kept (ended).
 */
@Injectable()
export class AdminImpersonationService {
  private readonly logger = new Logger(AdminImpersonationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly betterAuth: BetterAuthService<AuthConfig>,
    private readonly notices: BillingNoticeService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  /** Better Auth's session-cookie name, secret and attributes. */
  async cookieConfig(): Promise<SessionCookieConfig> {
    const instance = this.betterAuth.instance as unknown as {
      $context: Promise<{
        secret: string;
        authCookies: {
          sessionToken: {
            name: string;
            attributes: {
              httpOnly?: boolean;
              secure?: boolean;
              sameSite?: 'lax' | 'strict' | 'none' | 'Lax' | 'Strict' | 'None';
              path?: string;
              domain?: string;
            };
          };
        };
      }>;
    };
    const ctx = await instance.$context;
    const attrs = ctx.authCookies.sessionToken.attributes;
    const sameSite = (attrs.sameSite ?? 'lax').toLowerCase() as
      'lax' | 'strict' | 'none';
    return {
      name: ctx.authCookies.sessionToken.name,
      secret: ctx.secret,
      options: {
        httpOnly: attrs.httpOnly ?? true,
        secure: !!attrs.secure,
        sameSite,
        path: attrs.path ?? '/',
        ...(attrs.domain ? { domain: attrs.domain } : {}),
      },
    };
  }

  async start(
    ctx: AdminContext & { sessionId: string },
    targetUserId: string,
    input: StartImpersonationInput,
    now = new Date(),
  ): Promise<{
    sessionToken: string;
    impersonationId: string;
    expiresAt: Date;
    mode: 'read' | 'write';
    targetUser: { id: string; name: string | null };
  }> {
    const reason = input.reason.trim();
    if (!reason) {
      throw new BadRequestException({
        code: 'BAD_REQUEST',
        message: 'Give a reason for the support session.',
      });
    }
    const mode = input.mode === 'write' ? 'write' : 'read';
    const minutes = Math.min(
      Math.max(input.durationMinutes ?? IMPERSONATION_DEFAULT_MINUTES, 5),
      IMPERSONATION_MAX_MINUTES,
    );
    if (mode === 'write') {
      await assertStepUp(
        this.prisma,
        ctx.sessionId,
        'impersonation.write',
        now,
      );
    }

    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        banned: true,
        banExpires: true,
        deletionRequestedAt: true,
      },
    });
    if (!target) throw new NotFoundException('User not found');
    const refuse = (why: string, message: string) =>
      new BadRequestException({
        code: 'IMPERSONATION_TARGET_INVALID',
        message,
        details: { reason: why },
      });
    if (target.id === ctx.adminId) {
      throw refuse('self', "You can't start a support session as yourself.");
    }
    if (target.role === 'super_admin') {
      throw refuse('super_admin', "Super admins can't be impersonated.");
    }
    if (target.banned && (!target.banExpires || target.banExpires > now)) {
      throw refuse('banned', 'This user is banned.');
    }
    if (target.deletionRequestedAt) {
      throw refuse('pending_deletion', 'This account is being deleted.');
    }

    const expiresAt = new Date(now.getTime() + minutes * 60_000);
    const token = randomBytes(24).toString('base64url');
    const impSessionId = randomUUID();

    const imp = await this.prisma.$transaction(async (tx) => {
      // Close this admin's stale open rows: run out, or their session gone
      // (signed out, revoked by a ban), so they can start again.
      const open = await tx.impersonationSession.findMany({
        where: { adminUserId: ctx.adminId, endedAt: null },
        select: { id: true, impSessionId: true, expiresAt: true },
      });
      for (const row of open) {
        const live = await tx.session.findUnique({
          where: { id: row.impSessionId },
          select: { id: true },
        });
        if (row.expiresAt > now && live) {
          throw new ConflictException({
            code: 'IMPERSONATION_ACTIVE',
            message: 'You already have a support session open. Stop it first.',
          });
        }
        await tx.impersonationSession.update({
          where: { id: row.id },
          data: {
            endedAt: now,
            endReason: row.expiresAt <= now ? 'expired' : 'session_gone',
          },
        });
        if (live) await tx.session.delete({ where: { id: row.impSessionId } });
      }

      await tx.session.create({
        data: {
          id: impSessionId,
          token,
          userId: target.id,
          expiresAt,
          impersonatedBy: ctx.adminId,
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
        },
      });
      const created = await tx.impersonationSession.create({
        data: {
          adminUserId: ctx.adminId,
          targetUserId: target.id,
          adminSessionId: ctx.sessionId,
          impSessionId,
          expiresAt,
          reason: reason.slice(0, 500),
          mode,
        },
      });
      await writePlatformAudit(tx, {
        actorUserId: ctx.adminId,
        action: 'admin.impersonation.start',
        targetType: 'impersonation',
        targetId: target.id,
        reason,
        impersonationSessionId: created.id,
        after: { mode, minutes, expiresAt: expiresAt.toISOString() },
        ip: ctx.ipAddress ?? null,
        userAgent: ctx.userAgent ?? null,
      });
      return created;
    });

    this.logger.log(
      `Admin ${ctx.adminId} started a ${mode} support session as ${maskEmail(target.email)} for ${minutes} min`,
    );
    void this.notifyTarget(imp.id, target, reason, mode, now).catch((err) =>
      this.logger.warn(
        `Support-access notice for ${imp.id} failed: ${err instanceof Error ? err.message : err}`,
      ),
    );

    return {
      sessionToken: token,
      impersonationId: imp.id,
      expiresAt,
      mode,
      targetUser: { id: target.id, name: target.name },
    };
  }

  /** "Ocopus support viewed your account" (§9), once per session. */
  async notifyTarget(
    impersonationId: string,
    target: { id: string; email: string; name: string | null },
    reason: string,
    mode: 'read' | 'write',
    at: Date,
  ) {
    return this.notices.deliver(
      `support_access:${impersonationId}`,
      target.id,
      null,
      () =>
        Promise.resolve({
          email: target.email,
          data: {
            subject: 'Our support team opened your account',
            preheader: `Support access on ${fmt.format(at)}`,
            heading: 'Our support team opened your account',
            paragraphs: [
              `On ${fmt.format(at)} (IST) a member of our support team signed in to your account to help.`,
              `Reason given: ${reason}`,
              mode === 'write'
                ? 'They could make changes, but not to billing, payment settings, refunds, API keys or your sign-in settings.'
                : 'It was read-only: nothing could be changed.',
              'You can see every support session on your Security page. If you did not expect this, reply to this email.',
            ],
            actions: [
              {
                label: 'Open Security',
                url: `${primaryFrontendUrl()}/dashboard/security`,
              },
            ],
          },
        }),
      at,
    );
  }

  /**
   * Stop (§9, ADM-FR-03). `sessionId` is the support session's own id (the
   * request is authenticated by it); `adminCookie` is the admin's original
   * signed session cookie. Returns the admin's token to restore, or null
   * when the admin's session can't be restored (expired, demoted, banned):
   * the support session ends either way.
   */
  async stop(
    sessionId: string,
    adminCookie: string | undefined,
    ctx: { ipAddress?: string; userAgent?: string },
    now = new Date(),
  ): Promise<{ adminToken: string | null }> {
    const imp = await this.prisma.impersonationSession.findUnique({
      where: { impSessionId: sessionId },
    });
    if (!imp || imp.endedAt) {
      throw new BadRequestException({
        code: 'NOT_IMPERSONATING',
        message: 'This is not a support session.',
      });
    }
    const { secret } = await this.cookieConfig();
    const adminToken = verifySessionCookie(adminCookie, secret);
    const adminSession = adminToken
      ? await this.prisma.session.findUnique({
          where: { token: adminToken },
          select: {
            id: true,
            expiresAt: true,
            user: { select: { id: true, role: true, banned: true } },
          },
        })
      : null;
    const restorable =
      !!adminSession &&
      adminSession.id === imp.adminSessionId &&
      adminSession.expiresAt > now &&
      adminSession.user.id === imp.adminUserId &&
      adminSession.user.role === 'super_admin' &&
      !adminSession.user.banned;

    await this.prisma.$transaction(async (tx) => {
      await tx.session.deleteMany({ where: { id: imp.impSessionId } });
      await tx.impersonationSession.update({
        where: { id: imp.id },
        data: {
          endedAt: now,
          endReason: imp.expiresAt <= now ? 'expired' : 'stopped',
        },
      });
      await writePlatformAudit(tx, {
        actorUserId: imp.adminUserId,
        action: 'admin.impersonation.stop',
        targetType: 'impersonation',
        targetId: imp.targetUserId,
        impersonationSessionId: imp.id,
        after: {
          restored: restorable,
          expired: imp.expiresAt <= now,
        },
        ip: ctx.ipAddress ?? null,
        userAgent: ctx.userAgent ?? null,
      });
    });
    await invalidateUserAccess(this.cache, this.prisma, imp.targetUserId);
    this.logger.log(
      `Admin ${imp.adminUserId} stopped support session ${imp.id} (restored: ${restorable})`,
    );
    return { adminToken: restorable ? adminToken : null };
  }

  /** The cookie value that holds the admin's own session while impersonating. */
  signedAdminCookie(token: string, secret: string): string {
    return signSessionToken(token, secret);
  }
}
