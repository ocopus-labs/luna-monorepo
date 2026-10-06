import { formatDate, type BusinessContext } from '@ocopus/client-core';
import { OWNER_ROLES, getRoleDisplayName, type UserRole } from '@ocopus/domain';

/**
 * Shell facts derived from the business context on the server, so the browser
 * receives plain values and never needs the capability manifest itself.
 */

export interface PlanNotice {
  readonly tone: 'warning' | 'destructive';
  readonly title: string;
  readonly body: string;
}

export function roleLabel(role: string): string {
  return getRoleDisplayName(role as UserRole) || role;
}

export function isOwner(role: string): boolean {
  return OWNER_ROLES.includes(role as UserRole);
}

/** Plan badge (FND-FR-116): owners only; an unknown or missing plan is Free. */
export function planBadge(ctx: BusinessContext): string | null {
  if (!isOwner(ctx.role)) return null;
  return ctx.subscription?.planName ?? (ctx.tier === 'FREE' ? 'Free' : ctx.tier);
}

/** The sidebar plan card, only when the plan needs attention (FND-FR-116). */
export function planNotice(ctx: BusinessContext): PlanNotice | null {
  if (!isOwner(ctx.role)) return null;
  const timeZone = ctx.business.timezone;
  const sub = ctx.subscription;
  if (sub?.status === 'past_due') {
    return {
      tone: 'destructive',
      title: 'Payment failed',
      body: 'Update your payment method to keep your plan.',
    };
  }
  if (sub?.cancelAtPeriodEnd && sub.currentPeriodEnd) {
    return {
      tone: 'warning',
      title: `Cancels on ${formatDate(sub.currentPeriodEnd, { timeZone })}`,
      body: 'Your plan ends then unless you resume it.',
    };
  }
  if (ctx.graceActive && ctx.business.featureGraceExpiresAt) {
    return {
      tone: 'warning',
      title: `Read-only from ${formatDate(ctx.business.featureGraceExpiresAt, { timeZone })}`,
      body: 'Some features stop accepting changes after this date.',
    };
  }
  return null;
}
