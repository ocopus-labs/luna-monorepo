import { unwrap, type Schema } from '@ocopus/contract';
import { m } from '@ocopus/i18n/messages';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';

/**
 * Loyalty (customers-brief §5.2 Loyalty section, §5.4). Every figure here is
 * a server figure (points, liability, rates, member counts): the web never
 * sums points or money. No contact details anywhere in these shapes.
 */

export type LoyaltySummary = Schema<'LoyaltySummaryDto'>;
export type LoyaltyLedger = Schema<'LoyaltyLedgerResponseDto'>;
export type LoyaltyLedgerRow = Schema<'LoyaltyLedgerRowDto'>;
export type LoyaltyReferral = Schema<'LoyaltyReferralResponseDto'>;
export type LoyaltyOverview = Schema<'LoyaltyOverviewResponseDto'>;
export type LoyaltyTier = Schema<'LoyaltyTierDto'>;
export type LoyaltyPromotion = Schema<'LoyaltyPromotionDto'>;
export type LoyaltyTierInput = Schema<'TierDto'>;
export type LoyaltyPromotionInput = Schema<'CreatePromotionDto'>;
export type LoyaltyPromotionPatch = Schema<'UpdatePromotionDto'>;
export type LoyaltyAdjustInput = Schema<'AdjustPointsDto'>;

/** Query keys under `biz:<id>:loyalty…`, released with the business. */
export const loyaltyKeys = {
  all: (businessId: string) => ['biz', businessId, 'loyalty'] as const,
  summary: (businessId: string, customerId: string) =>
    ['biz', businessId, 'loyalty', 'summary', customerId] as const,
  ledger: (businessId: string, customerId: string, offset: number) =>
    ['biz', businessId, 'loyalty', 'ledger', customerId, offset] as const,
  referral: (businessId: string, customerId: string) =>
    ['biz', businessId, 'loyalty', 'referral', customerId] as const,
  overview: (businessId: string, from: string | null, to: string | null) =>
    ['biz', businessId, 'loyalty', 'overview', from, to] as const,
  tiers: (businessId: string) => ['biz', businessId, 'loyalty', 'tiers'] as const,
  promotions: (businessId: string) => ['biz', businessId, 'loyalty', 'promotions'] as const,
} as const;

/**
 * A points change (adjust, redemption on a bill, a refund) moves the
 * customer's summary and ledger, the overview figures and the customers list
 * points column (customers-brief §12.1).
 */
export async function invalidateLoyalty(
  queryClient: QueryClient,
  businessId: string,
  customerId?: string,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: loyaltyKeys.all(businessId) }),
    ...(customerId
      ? [
          queryClient.invalidateQueries({
            queryKey: ['biz', businessId, 'customers', 'detail', customerId],
          }),
        ]
      : []),
    queryClient.invalidateQueries({ queryKey: ['biz', businessId, 'customers', 'list'] }),
  ]);
}

const biz = (businessId: string) => ({ params: { path: { businessId } } });
const cust = (businessId: string, customerId: string) => ({
  params: { path: { businessId, customerId } },
});

export async function fetchLoyaltySummary(
  client: PolicyClient,
  businessId: string,
  customerId: string,
): Promise<LoyaltySummary> {
  const r = await unwrap(
    client.api.GET(
      '/api/v1/business/{businessId}/loyalty/customers/{customerId}',
      cust(businessId, customerId),
    ),
  );
  return r.summary;
}

export async function fetchLoyaltyLedger(
  client: PolicyClient,
  businessId: string,
  customerId: string,
  page: { limit?: number; offset?: number } = {},
): Promise<LoyaltyLedger> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/loyalty/customers/{customerId}/transactions', {
      params: {
        path: { businessId, customerId },
        query: { limit: String(page.limit ?? 10), offset: String(page.offset ?? 0) },
      },
    }),
  );
}

export async function fetchLoyaltyReferral(
  client: PolicyClient,
  businessId: string,
  customerId: string,
): Promise<LoyaltyReferral['referral']> {
  const r = await unwrap(
    client.api.GET(
      '/api/v1/business/{businessId}/loyalty/customers/{customerId}/referral',
      cust(businessId, customerId),
    ),
  );
  return r.referral;
}

export async function generateLoyaltyReferral(
  client: PolicyClient,
  businessId: string,
  customerId: string,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/loyalty/referrals', {
      ...biz(businessId),
      body: { customerId },
    }),
  );
}

/** Manual ± points (M+). One attempt key per dialog, reused on retry. */
export async function adjustLoyaltyPoints(
  client: PolicyClient,
  businessId: string,
  customerId: string,
  body: LoyaltyAdjustInput,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/loyalty/customers/{customerId}/adjust', {
      ...cust(businessId, customerId),
      body,
    }),
  );
}

export async function fetchLoyaltyOverview(
  client: PolicyClient,
  businessId: string,
  range: { from?: string | null; to?: string | null } = {},
): Promise<LoyaltyOverview> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/loyalty/overview', {
      params: {
        path: { businessId },
        query: {
          ...(range.from ? { from: range.from } : {}),
          ...(range.to ? { to: range.to } : {}),
        },
      },
    }),
  );
}

export async function fetchLoyaltyTiers(
  client: PolicyClient,
  businessId: string,
): Promise<LoyaltyTier[]> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/loyalty/tiers', biz(businessId)),
  );
  return r.tiers;
}

/** Replace the whole tier table (422 LOYALTY_TIER_ORDER when out of order). */
export async function saveLoyaltyTiers(
  client: PolicyClient,
  businessId: string,
  tiers: LoyaltyTierInput[],
): Promise<LoyaltyTier[]> {
  const r = await unwrap(
    client.api.PUT('/api/v1/business/{businessId}/loyalty/tiers', {
      ...biz(businessId),
      body: { tiers },
    }),
  );
  return r.tiers;
}

export async function fetchLoyaltyPromotions(
  client: PolicyClient,
  businessId: string,
): Promise<LoyaltyPromotion[]> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/loyalty/promotions', {
      params: { path: { businessId }, query: { all: 'true' } },
    }),
  );
  return r.promotions;
}

export async function createLoyaltyPromotion(
  client: PolicyClient,
  businessId: string,
  body: LoyaltyPromotionInput,
): Promise<LoyaltyPromotion> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/loyalty/promotions', {
      ...biz(businessId),
      body,
    }),
  );
  return r.promotion;
}

export async function updateLoyaltyPromotion(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: LoyaltyPromotionPatch,
): Promise<LoyaltyPromotion> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/loyalty/promotions/{id}', {
      params: { path: { businessId, id } },
      body,
    }),
  );
  return r.promotion;
}

/** What a ledger row says, in words, in the UI language (no PII; the order number at most). */
export function loyaltyRowLabel(row: LoyaltyLedgerRow): string {
  const withOrder = (label: string) =>
    row.orderNumber ? m.loyalty_row_with_order({ label, order: row.orderNumber }) : label;
  const refund = /refund/i.test(row.description);
  switch (row.type) {
    case 'earn':
      if (row.sourceType === 'promotion') return withOrder(m.loyalty_row_bonus());
      if (row.sourceType === 'referral') return m.loyalty_row_referral();
      return withOrder(m.loyalty_row_earned());
    case 'redeem':
      return withOrder(m.loyalty_row_redeemed());
    case 'redeem_release':
      return withOrder(refund ? m.loyalty_row_returned_refund() : m.loyalty_row_returned());
    case 'reverse':
      return withOrder(refund ? m.loyalty_row_reversed_refund() : m.loyalty_row_reversed());
    case 'expire':
      return m.loyalty_row_expired();
    case 'adjust':
      return row.actorName ? m.loyalty_row_adjusted_by({ name: row.actorName }) : m.loyalty_row_adjusted();
    case 'merge_in':
      return m.loyalty_row_merge_in();
    case 'merge_out':
      return m.loyalty_row_merge_out();
    case 'erase':
      return m.loyalty_row_erased();
    default:
      return row.description;
  }
}
