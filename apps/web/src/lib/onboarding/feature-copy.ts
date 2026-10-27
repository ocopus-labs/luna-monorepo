import { m } from '@ocopus/i18n/messages';
import type { Vertical } from '@ocopus/domain/browser';

/**
 * Restaurant-voiced one-liners for the features step, keyed by feature slug.
 * The registry's descriptions are generic across verticals; these say what a
 * restaurant, cafe, bar or food truck gets. A slug missing here falls back to
 * the registry text. Messages, so call `featureCopy` in markup (i18n PR 5).
 */
const FEATURE_COPY: Readonly<Record<string, (vertical: Vertical) => string>> = {
  tables: m.onboarding_feat_copy_tables,
  // QA ONB-3: the catalog and stock lines follow the business's vertical.
  menu: (vertical) => m.onboarding_feat_copy_menu({ vertical }),
  kds: m.onboarding_feat_copy_kds,
  reservations: m.onboarding_feat_copy_reservations,
  'qr-ordering': m.onboarding_feat_copy_qr_ordering,
  inventory: (vertical) => m.onboarding_feat_copy_inventory({ vertical }),
  expenses: m.onboarding_feat_copy_expenses,
  loyalty: m.onboarding_feat_copy_loyalty,
  team: m.onboarding_feat_copy_team,
  analytics: m.onboarding_feat_copy_analytics,
  delivery: m.onboarding_feat_copy_delivery,
  scheduling: m.onboarding_feat_copy_scheduling,
  'ai-assistant': m.onboarding_feat_copy_ai_assistant,
};

export function featureCopy(
  slug: string,
  fallback: string,
  vertical: Vertical = 'restaurant',
): string {
  return FEATURE_COPY[slug]?.(vertical) ?? fallback;
}
