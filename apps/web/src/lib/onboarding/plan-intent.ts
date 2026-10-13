import { planSlugToTier } from '@ocopus/domain/browser';

/**
 * The plan picked on the pricing page (`?plan=` on `/register`, AUTH-FR-10,
 * MKT-BE-1) against what the new business actually starts on. The trial is
 * automatic and nothing is bought from onboarding, so the intent only
 * changes copy: when a paid plan was picked and the business isn't on it
 * (the trial is another plan, or the owner isn't eligible for one), the
 * launch step points at that plan in billing. Free or the plan the business
 * already has says nothing.
 */
export interface PlanIntentNote {
  readonly slug: string;
  /** Billing settings with the picked plan marked. */
  readonly href: string;
}

export function planIntentNote(
  intent: string | null,
  startsOn: { slug: string } | null,
  billingHref: string,
): PlanIntentNote | null {
  if (!intent || !startsOn) return null;
  if (planSlugToTier(intent) === 'FREE' || intent === startsOn.slug) return null;
  return { slug: intent, href: `${billingHref}?plan=${encodeURIComponent(intent)}#plans` };
}

/** `?plan=` on billing settings: a paid plan slug to mark, else null. */
export function suggestedPlanSlug(raw: string | null): string | null {
  const s = raw?.trim().toLowerCase() ?? '';
  return s && planSlugToTier(s) !== 'FREE' ? s : null;
}
