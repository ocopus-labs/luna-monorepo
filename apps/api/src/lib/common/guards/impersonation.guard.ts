import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  impersonationDecision,
  isImpersonationControlPath,
  requestPath,
  type ImpersonationMode,
} from 'src/lib/auth/impersonation-policy';
import { writePlatformAudit } from 'src/lib/billing/platform-audit';
import { TenantContext } from 'src/lib/tenant/tenant-context';
import { setSupportSessionCheck } from 'src/lib/common/utils/socket-session.util';
import { supportSessionOpen } from 'src/lib/common/utils/impersonation.util';

/** What the guard leaves on `request.impersonation` for an allowed request. */
export interface RequestImpersonation {
  id: string;
  adminUserId: string;
  targetUserId: string;
  mode: ImpersonationMode;
}

type ImpersonationPrisma = Pick<
  PrismaService,
  'impersonationSession' | 'platformAuditLog'
>;

/**
 * Support access (platform-admin brief §9, D16, BE-PA-23). Runs after
 * AuthGuard on every route. A session with Better Auth's `impersonatedBy` is
 * a support session; its `ImpersonationSession` row is the source of truth
 * (Better Auth may refresh the session's own expiry, the row never moves):
 *
 * - no open row → 401 (the session was ended; the web reloads);
 * - past `expiresAt` → 403 `IMPERSONATION_EXPIRED`, except stop and status;
 * - money/credential routes → 403 `IMPERSONATION_BLOCKED` in both modes;
 * - read mode → every write 403 `IMPERSONATION_READ_ONLY`;
 * - an allowed write writes a platform audit row (`impersonation.write`) and
 *   puts the admin's id on the request's tenant scope, so tenant
 *   `audit_logs.details.impersonatorId` carries it (Prisma extension).
 */
@Injectable()
export class ImpersonationGuard implements CanActivate {
  private readonly logger = new Logger(ImpersonationGuard.name);

  constructor(private readonly prisma: PrismaService) {
    // Sockets don't pass through guards: the socket session resolver asks
    // the same row whether a support session is still open (§9).
    setSupportSessionCheck(supportSessionOpen(prisma));
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<
      Parameters<typeof checkImpersonation>[1] & {
        session?: {
          session?: { id?: string; impersonatedBy?: string | null };
        };
      }
    >();
    const session = req.session?.session;
    if (!session?.impersonatedBy || !session.id) return true;
    return checkImpersonation(this.prisma, req, session.id, new Date());
  }
}

export async function checkImpersonation(
  prisma: ImpersonationPrisma,
  req: {
    method: string;
    originalUrl?: string;
    url: string;
    ip?: string;
    headers?: Record<string, string | string[] | undefined>;
    impersonation?: RequestImpersonation;
  },
  sessionId: string,
  now: Date,
): Promise<true> {
  const url = req.originalUrl || req.url;
  const imp = await prisma.impersonationSession.findUnique({
    where: { impSessionId: sessionId },
    select: {
      id: true,
      adminUserId: true,
      targetUserId: true,
      mode: true,
      expiresAt: true,
      endedAt: true,
    },
  });
  if (!imp || imp.endedAt) {
    throw new UnauthorizedException({
      code: 'UNAUTHENTICATED',
      message: 'This support session has ended. Sign in again.',
    });
  }
  const mode: ImpersonationMode = imp.mode === 'write' ? 'write' : 'read';
  if (imp.expiresAt <= now && !isImpersonationControlPath(url)) {
    throw new ForbiddenException({
      code: 'IMPERSONATION_EXPIRED',
      message: 'This support session has run out. Stop it to go back.',
      details: { expiresAt: imp.expiresAt.toISOString() },
    });
  }
  const decision = impersonationDecision(req.method, url, mode);
  if (decision.allow === false) {
    throw new ForbiddenException({
      code: decision.code,
      message: decision.message,
    });
  }

  req.impersonation = {
    id: imp.id,
    adminUserId: imp.adminUserId,
    targetUserId: imp.targetUserId,
    mode,
  };
  const method = req.method.toUpperCase();
  const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  if (isWrite && !isImpersonationControlPath(url)) {
    const store = TenantContext.get();
    if (store) store.impersonatorId = imp.adminUserId;
    const ua = req.headers?.['user-agent'];
    await writePlatformAudit(prisma, {
      actorUserId: imp.adminUserId,
      action: 'impersonation.write',
      targetType: 'impersonation',
      targetId: imp.targetUserId,
      restaurantId: store?.restaurantId ?? null,
      impersonationSessionId: imp.id,
      after: { method, path: requestPath(url).slice(0, 200) },
      ip: req.ip ?? null,
      userAgent: Array.isArray(ua) ? ua[0] : (ua ?? null),
    });
  }
  return true;
}
