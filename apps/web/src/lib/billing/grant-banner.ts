import {
  STORAGE_KEYS,
  formatDate,
  readStored,
  writeStored,
  type BillingBanner,
  type BusinessContext,
  type StorageAreas,
} from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { getLocale } from '@ocopus/i18n/runtime';
import { featureLabel, tierLabel } from '$lib/settings/feature-labels';

/**
 * Pricing v3 P3: the owner's in-app notice for grandfather and comp grants
 * (`billing.endingGrants`), on the same days the emails go out: for the
 * first 14 days after the grant starts, then from 30 days before it ends.
 * Lists the grants that end first (one run gives them one end date) and
 * when. Owners only (the caller checks the role); never a guest surface.
 */

const DAY_MS = 86_400_000;
export const GRANT_BANNER_START_DAYS = 14;
export const GRANT_BANNER_ENDING_DAYS = 30;
/** The notice comes back once at this mark, after a dismissal (decision 2026-10-24). */
export const GRANT_BANNER_WEEK_DAYS = 7;
/** …and again on the last day. */
export const GRANT_BANNER_LAST_DAYS = 1;

/**
 * Where in the grant's life the notice is: the first 14 days (`start`), the
 * 30-day window (`ending`), its last week (`week`) and its last day
 * (`last-day`). A dismissal holds for one stage, so the owner who hid it in
 * the 30-day window sees it once at 7 days and again on the last day.
 */
export type GrantBannerStage = 'start' | 'ending' | 'week' | 'last-day';

/** A grant notice plus the key its dismissal is stored under. */
export interface GrantBannerView {
  readonly banner: BillingBanner;
  /** `<businessId>|<source>|<end>|<stage>`; per business and milestone. */
  readonly dismissKey: string;
}

type Billing = BusinessContext['billing'];

const TIER_PREFIX = 'tier:';

function joinList(items: string[]): string {
  try {
    return new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(items);
  } catch {
    return items.join(', ');
  }
}

export function grantBanner(
  billing: Billing,
  businessType: string,
  now: Date = new Date(),
): BillingBanner | null {
  return grantBannerView(billing, businessType, '', now)?.banner ?? null;
}

function stageOf(left: number, starting: boolean): GrantBannerStage {
  if (left <= GRANT_BANNER_LAST_DAYS * DAY_MS) return 'last-day';
  if (left <= GRANT_BANNER_WEEK_DAYS * DAY_MS) return 'week';
  if (left <= GRANT_BANNER_ENDING_DAYS * DAY_MS) return 'ending';
  return starting ? 'start' : 'ending';
}

/** The grant notice with its per-business, per-milestone dismissal key. */
export function grantBannerView(
  billing: Billing,
  businessType: string,
  businessId: string,
  now: Date = new Date(),
): GrantBannerView | null {
  const live = (billing.endingGrants ?? []).filter((g) => Date.parse(g.expiresAt) > now.getTime());
  if (live.length === 0) return null;
  // The soonest end (the money guardrail bans `.reduce` in billing files).
  const first = [...live].sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt))[0];
  if (!first) return null;
  const end = Date.parse(first.expiresAt);
  const group = live.filter((g) => Date.parse(g.expiresAt) === end && g.source === first.source);
  const left = end - now.getTime();
  const started = Math.max(...group.map((g) => Date.parse(g.createdAt)));
  const starting = now.getTime() - started <= GRANT_BANNER_START_DAYS * DAY_MS;
  const ending = left <= GRANT_BANNER_ENDING_DAYS * DAY_MS;
  if (!starting && !ending) return null;

  const date = formatDate(first.expiresAt);
  const comp = first.source === 'comp';
  const dismissKey = [businessId, first.source, first.expiresAt, stageOf(left, starting)].join('|');
  const tiers = group.filter((g) => g.slug.startsWith(TIER_PREFIX));
  const tier = tiers[0];
  if (comp && tier && tiers.length === group.length) {
    const plan = tierLabel(tier.slug.slice(TIER_PREFIX.length));
    return {
      dismissKey,
      banner: {
        kind: 'grant-ending',
        tone: ending ? 'warning' : 'info',
        title: m.billing_grant_banner_tier_title({ plan, date }),
        body: ending ? m.billing_cc_banner_comp_body() : m.billing_grant_banner_tier_body(),
        action: m.billing_cc_banner_choose_plan(),
      },
    };
  }
  const names = [
    ...new Set(
      group.map((g) =>
        g.slug.startsWith(TIER_PREFIX)
          ? comp
            ? tierLabel(g.slug.slice(TIER_PREFIX.length))
            : m.billing_grant_devices()
          : featureLabel(g.slug, businessType),
      ),
    ),
  ];
  return {
    dismissKey,
    banner: {
      kind: 'grant-ending',
      tone: ending ? 'warning' : 'info',
      title: m.billing_grant_banner_features_title({ features: joinList(names), date }),
      body: ending ? m.billing_grant_banner_ending_body() : m.billing_grant_banner_start_body(),
      action: m.billing_cc_banner_choose_plan(),
    },
  };
}

/** The grant notices this device hid (`grantBannerDismissed`). */
export function readDismissedGrantBanners(areas: StorageAreas): string[] {
  const v = readStored<unknown>(areas, STORAGE_KEYS.grantBannerDismissed);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** Remember a hidden notice (one milestone of one business); keeps the last 20. */
export function rememberDismissedGrantBanner(areas: StorageAreas, key: string): string[] {
  const next = [...readDismissedGrantBanners(areas).filter((k) => k !== key), key].slice(-20);
  writeStored(areas, STORAGE_KEYS.grantBannerDismissed, next);
  return next;
}
