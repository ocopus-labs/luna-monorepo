import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/**
 * Step-up 2FA (platform-admin brief §8, D15): a sensitive admin action needs
 * a 2FA code entered on this session within the last 15 minutes. Required
 * for granting `super_admin`, impersonation with changes, plan price/product
 * changes (and new versions), turning maintenance on, and bulk actions over
 * 10 rows. The code is checked by Better Auth's two-factor plugin
 * (`POST /admin/step-up`); this only reads when it last succeeded.
 */
export const STEP_UP_WINDOW_MS = 15 * 60 * 1000;
export const BULK_STEP_UP_THRESHOLD = 10;

export type StepUpPrisma = {
  platformStepUp: Pick<
    Prisma.TransactionClient['platformStepUp'],
    'findUnique'
  >;
};

export interface StepUpState {
  verified: boolean;
  verifiedAt: Date | null;
  expiresAt: Date | null;
}

export async function loadStepUp(
  prisma: StepUpPrisma,
  sessionId: string | null | undefined,
  now: Date = new Date(),
): Promise<StepUpState> {
  if (!sessionId) return { verified: false, verifiedAt: null, expiresAt: null };
  const row = await prisma.platformStepUp.findUnique({
    where: { sessionId },
    select: { verifiedAt: true },
  });
  if (!row) return { verified: false, verifiedAt: null, expiresAt: null };
  const expiresAt = new Date(row.verifiedAt.getTime() + STEP_UP_WINDOW_MS);
  return { verified: expiresAt > now, verifiedAt: row.verifiedAt, expiresAt };
}

/** Throws `STEP_UP_REQUIRED` unless the session stepped up recently. */
export async function assertStepUp(
  prisma: StepUpPrisma,
  sessionId: string | null | undefined,
  action: string,
  now: Date = new Date(),
): Promise<void> {
  const state = await loadStepUp(prisma, sessionId, now);
  if (state.verified) return;
  throw new ForbiddenException({
    code: 'STEP_UP_REQUIRED',
    message: 'Enter a code from your authenticator app to continue.',
    details: { action, windowMinutes: STEP_UP_WINDOW_MS / 60_000 },
  });
}
