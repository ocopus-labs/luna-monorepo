import type { PlanCatalog } from '@ocopus/client-core';
import type { PlansSnapshot, TrialInfo } from './plans';

/**
 * The trial line (D16): "Pro free for 14 days on your first outlet. No card."
 * Days and plan come from the API's `trial` (MKT-BE-2); when the build had no
 * prices, from `PUBLIC_TRIAL_DAYS` on Pro. Trials off → "Start on Free".
 */
export function trialOf(snap: PlansSnapshot, fallbackDays: number): TrialInfo | null {
  return snap.status === 'ok' ? snap.trial : { days: fallbackDays, planSlug: 'pro' };
}

export function planName(slug: string, catalog?: PlanCatalog): string {
  const found = catalog?.plans.find((p) => p.slug === slug)?.name;
  return found || slug.charAt(0).toUpperCase() + slug.slice(1);
}

export function trialLine(trial: TrialInfo | null, catalog?: PlanCatalog): string {
  if (!trial) return 'Start on the Free plan. No card.';
  return `${planName(trial.planSlug, catalog)} free for ${trial.days} days on your first outlet. No card.`;
}

/** The short line under the hero CTA: "14 days free · no card". */
export function trialShort(trial: TrialInfo | null): string {
  return trial ? `${trial.days} days free · no card` : 'Free plan · no card';
}
