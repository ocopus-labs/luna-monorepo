import type { PrismaService } from 'src/modules/prisma/prisma.service';

/** Impersonation state of one session (BE-08), or null when not impersonating. */
export interface ImpersonationState {
  active: true;
  adminId: string;
  adminName: string | null;
  targetUserId: string;
  targetName: string | null;
  /** `read` (default) or `write` (step-up) (D16). */
  mode: 'read' | 'write';
  expiresAt: Date;
  /** Past `expiresAt`: everything but stop and status is refused. */
  expired: boolean;
}

export type ImpersonationPrisma = Pick<
  PrismaService,
  'impersonationSession' | 'user'
>;

/**
 * Whether `sessionId` is an open support (impersonation) session, from the
 * server-side `ImpersonationSession` row (platform-admin brief §9). The web
 * shells render the banner from this, never from a cookie. A stopped session
 * reads as not impersonating; one past its time reads as `expired` so the
 * banner can say so and offer Stop.
 */
export async function loadImpersonationState(
  prisma: ImpersonationPrisma,
  sessionId: string | null | undefined,
  now: Date = new Date(),
): Promise<ImpersonationState | null> {
  if (!sessionId) return null;
  const row = await prisma.impersonationSession.findUnique({
    where: { impSessionId: sessionId },
    select: {
      adminUserId: true,
      targetUserId: true,
      expiresAt: true,
      endedAt: true,
      mode: true,
    },
  });
  if (!row || row.endedAt) return null;

  const users = await prisma.user.findMany({
    where: { id: { in: [row.adminUserId, row.targetUserId] } },
    select: { id: true, name: true },
  });
  const nameOf = (id: string) => users.find((u) => u.id === id)?.name ?? null;

  return {
    active: true,
    adminId: row.adminUserId,
    adminName: nameOf(row.adminUserId),
    targetUserId: row.targetUserId,
    targetName: nameOf(row.targetUserId),
    mode: row.mode === 'write' ? 'write' : 'read',
    expiresAt: row.expiresAt,
    expired: row.expiresAt <= now,
  };
}

/** An open support session whose time hasn't run out (sockets, §9). */
export function supportSessionOpen(
  prisma: Pick<PrismaService, 'impersonationSession'>,
) {
  return async (sessionId: string, now: Date = new Date()) => {
    const row = await prisma.impersonationSession.findUnique({
      where: { impSessionId: sessionId },
      select: { expiresAt: true, endedAt: true },
    });
    return !!row && !row.endedAt && row.expiresAt > now;
  };
}

/** One row of the target's "Support access" list (Security page, §9). */
export interface SupportAccessEntry {
  id: string;
  /** First name of the support agent only. */
  supportAgent: string | null;
  startedAt: Date;
  expiresAt: Date;
  endedAt: Date | null;
  mode: 'read' | 'write';
  reason: string | null;
  active: boolean;
}

/** The last 20 support sessions on `userId`'s account, newest first. */
export async function listSupportAccess(
  prisma: ImpersonationPrisma,
  userId: string,
  now: Date = new Date(),
): Promise<SupportAccessEntry[]> {
  const rows = await prisma.impersonationSession.findMany({
    where: { targetUserId: userId },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: {
      id: true,
      adminUserId: true,
      createdAt: true,
      expiresAt: true,
      endedAt: true,
      mode: true,
      reason: true,
    },
  });
  const ids = [...new Set(rows.map((r) => r.adminUserId))];
  const admins = ids.length
    ? await prisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true },
      })
    : [];
  return rows.map((r) => ({
    id: r.id,
    supportAgent:
      admins
        .find((a) => a.id === r.adminUserId)
        ?.name?.trim()
        .split(/\s+/)[0] ?? null,
    startedAt: r.createdAt,
    expiresAt: r.expiresAt,
    endedAt: r.endedAt,
    mode: r.mode === 'write' ? 'write' : 'read',
    reason: r.reason,
    active: !r.endedAt && r.expiresAt > now,
  }));
}
