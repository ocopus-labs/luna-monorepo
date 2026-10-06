import type { PrismaService } from 'src/modules/prisma/prisma.service';

/** Impersonation state of one session (BE-08), or null when not impersonating. */
export interface ImpersonationState {
  active: true;
  adminId: string;
  adminName: string | null;
  targetUserId: string;
  targetName: string | null;
  expiresAt: Date;
}

export type ImpersonationPrisma = Pick<
  PrismaService,
  'impersonationSession' | 'user'
>;

/**
 * Whether `sessionId` is an impersonation session, from the server-side
 * `ImpersonationSession` row that `POST /admin/users/:id/impersonate` writes.
 * The web shell renders its banner from this, never from a cookie.
 *
 * An expired row reads as not impersonating: the session it names has expired
 * with it.
 */
export async function loadImpersonationState(
  prisma: ImpersonationPrisma,
  sessionId: string | null | undefined,
  now: Date = new Date(),
): Promise<ImpersonationState | null> {
  if (!sessionId) return null;
  const row = await prisma.impersonationSession.findUnique({
    where: { impSessionId: sessionId },
    select: { adminUserId: true, targetUserId: true, expiresAt: true },
  });
  if (!row || row.expiresAt <= now) return null;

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
    expiresAt: row.expiresAt,
  };
}
