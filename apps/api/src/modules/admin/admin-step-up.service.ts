import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { fromNodeHeaders } from 'better-auth/node';
import type { IncomingHttpHeaders } from 'http';
import type { AuthConfig } from 'src/lib/auth/auth.config';
import {
  assertStepUp,
  loadStepUp,
  type StepUpState,
} from 'src/lib/auth/step-up';
import { writePlatformAudit } from 'src/lib/billing';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type { AdminContext } from './admin.service';

/** `ADMIN_REQUIRE_2FA=false` is honoured outside production only. */
export function adminRequires2fa(): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  return (process.env.ADMIN_REQUIRE_2FA ?? 'true').toLowerCase() !== 'false';
}

type TwoFactorApi = {
  verifyTOTP(opts: {
    body: { code: string };
    headers: Headers;
  }): Promise<unknown>;
  verifyBackupCode(opts: {
    body: { code: string };
    headers: Headers;
  }): Promise<unknown>;
};

/**
 * Step-up 2FA for sensitive admin actions (platform-admin brief §8, D15).
 *
 * The code is checked by Better Auth's two-factor plugin against the signed-in
 * session (its lockout and backup-code consumption apply); on success the
 * session's `platform_step_ups` row is stamped, and actions that need step-up
 * read it (`assertStepUp`, 15-minute window). Both outcomes are on the
 * platform audit.
 */
@Injectable()
export class AdminStepUpService {
  private readonly logger = new Logger(AdminStepUpService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly betterAuth: BetterAuthService<AuthConfig>,
  ) {}

  async status(
    userId: string,
    sessionId: string | undefined,
  ): Promise<StepUpState & { twoFactorEnabled: boolean }> {
    const [user, state] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { twoFactorEnabled: true },
      }),
      loadStepUp(this.prisma, sessionId),
    ]);
    return { ...state, twoFactorEnabled: !!user?.twoFactorEnabled };
  }

  require(sessionId: string | undefined, action: string): Promise<void> {
    return assertStepUp(this.prisma, sessionId, action);
  }

  async verify(
    ctx: AdminContext & { sessionId: string | undefined },
    code: string,
    headers: IncomingHttpHeaders,
    now = new Date(),
  ): Promise<StepUpState> {
    const sessionId = ctx.sessionId;
    if (!sessionId) {
      throw new ForbiddenException({
        code: 'STEP_UP_REQUIRED',
        message: 'Sign in again to continue.',
      });
    }
    const user = await this.prisma.user.findUnique({
      where: { id: ctx.adminId },
      select: { twoFactorEnabled: true },
    });
    if (!user?.twoFactorEnabled) {
      throw new ForbiddenException({
        code: 'ADMIN_TWO_FACTOR_REQUIRED',
        message:
          'Turn on two-step verification in your account security settings first.',
      });
    }
    const clean = code.replace(/[\s-]/g, '');
    const method = /^\d{6}$/.test(clean) ? 'totp' : 'backup_code';
    const api = this.betterAuth.api as unknown as TwoFactorApi;
    try {
      const opts = { body: { code: clean }, headers: fromNodeHeaders(headers) };
      if (method === 'totp') await api.verifyTOTP(opts);
      else await api.verifyBackupCode(opts);
    } catch {
      await writePlatformAudit(this.prisma, {
        actorUserId: ctx.adminId,
        action: 'admin.step_up.failed',
        targetType: 'session',
        targetId: ctx.sessionId,
        after: { method },
        ip: ctx.ipAddress ?? null,
        userAgent: ctx.userAgent ?? null,
      });
      throw new BadRequestException({
        code: 'STEP_UP_INVALID',
        message: "That code didn't work. Enter the current code from your app.",
      });
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.platformStepUp.upsert({
        where: { sessionId },
        create: {
          sessionId,
          userId: ctx.adminId,
          verifiedAt: now,
          method,
        },
        update: { verifiedAt: now, method, userId: ctx.adminId },
      });
      await writePlatformAudit(tx, {
        actorUserId: ctx.adminId,
        action: 'admin.step_up',
        targetType: 'session',
        targetId: ctx.sessionId,
        after: { method },
        ip: ctx.ipAddress ?? null,
        userAgent: ctx.userAgent ?? null,
      });
    });
    this.logger.log(`Admin ${ctx.adminId} stepped up (${method})`);
    return loadStepUp(this.prisma, ctx.sessionId, now);
  }
}
