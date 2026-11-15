import { unwrap, type Schema } from '@ocopus/contract';
import { m } from '@ocopus/i18n/messages';
import type { OfflineFlag } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';

/**
 * Orders › Offline review (OFF-04, offline-write-brief §4.8, §12.4,
 * BE-OFF-09): the orders the offline sync committed with flags, the
 * devices' chain state and stuck commands; a manager acknowledges flags.
 * MANAGER+ (the rows carry totals). Never persisted on the device.
 */
export type OfflineReviewList = Schema<'SyncReviewListResponseDto'>;
export type OfflineReviewItem = Schema<'SyncReviewItemDto'>;
export type OfflineReviewDevice = Schema<'SyncReviewDeviceDto'>;
export type OfflineStuckCommand = Schema<'SyncStuckCommandDto'>;

export const offlineReviewKeys = {
  all: (businessId: string) => ['biz', businessId, 'offline-review'] as const,
  list: (businessId: string, status: 'open' | 'resolved') =>
    ['biz', businessId, 'offline-review', status] as const,
};

export async function fetchOfflineReviews(
  client: PolicyClient,
  businessId: string,
  status: 'open' | 'resolved' = 'open',
): Promise<OfflineReviewList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/sync/reviews', {
      params: { path: { businessId }, query: { status } },
    }),
  );
}

export async function resolveOfflineReview(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  flags: readonly OfflineFlag[],
): Promise<Schema<'ResolveSyncReviewResponseDto'>> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/sync/reviews/{orderId}/resolve', {
      params: { path: { businessId, orderId } },
      body: { flags: [...flags] },
    }),
  );
}

/**
 * What each flag means for a manager (§4.8), in plain words. Getters read
 * the message in the UI language each time (so a screen re-renders on a
 * language change); the shape stays `{ title, action }`.
 */
const flagText = (title: () => string, action: () => string) => ({
  get title() {
    return title();
  },
  get action() {
    return action();
  },
});

export const OFFLINE_FLAG_TEXT: Readonly<
  Record<OfflineFlag, { readonly title: string; readonly action: string }>
> = {
  repriced: flagText(m.offline_flag_repriced_title, m.offline_flag_repriced_action),
  priced_from_offline_menu: flagText(
    m.offline_flag_offline_menu_title,
    m.offline_flag_offline_menu_action,
  ),
  oversold: flagText(m.offline_flag_oversold_title, m.offline_flag_oversold_action),
  sold_while_unavailable: flagText(m.offline_flag_sold_out_title, m.offline_flag_sold_out_action),
  item_deleted: flagText(m.offline_flag_item_deleted_title, m.offline_flag_item_deleted_action),
  item_shared: flagText(m.offline_flag_item_shared_title, m.offline_flag_item_shared_action),
  table_unseatable: flagText(m.offline_flag_table_title, m.offline_flag_table_action),
  redirected_to_merged_order: flagText(m.offline_flag_merged_title, m.offline_flag_merged_action),
  discount_over_offline_cap: flagText(
    m.offline_flag_discount_title,
    m.offline_flag_discount_action,
  ),
  offline_approval_refused: flagText(m.offline_flag_approval_title, m.offline_flag_approval_action),
  cash_over_offline_cap: flagText(m.offline_flag_cash_cap_title, m.offline_flag_cash_cap_action),
  overpaid_offline: flagText(m.offline_flag_overpaid_title, m.offline_flag_overpaid_action),
  plan_limit_exceeded: flagText(m.offline_flag_plan_title, m.offline_flag_plan_action),
  late_cash: flagText(m.offline_flag_late_cash_title, m.offline_flag_late_cash_action),
  upi_unverified: flagText(
    m.offline_flag_upi_unverified_title,
    m.offline_flag_upi_unverified_action,
  ),
  upi_over_offline_cap: flagText(m.offline_flag_upi_cap_title, m.offline_flag_upi_cap_action),
  upi_disputed: flagText(m.offline_flag_upi_disputed_title, m.offline_flag_upi_disputed_action),
  offline_price_adjustment: flagText(
    m.offline_flag_price_adjust_title,
    m.offline_flag_price_adjust_action,
  ),
  chain_broken: flagText(m.offline_flag_chain_title, m.offline_flag_chain_action),
  clock_suspect: flagText(m.offline_flag_clock_title, m.offline_flag_clock_action),
};

// ── Payments › UPI to verify (OFF-06, brief §8.2, BE-OFF-11) ─────────────

export type UpiVerificationList = Schema<'UpiVerificationListResponseDto'>;
export type UpiVerificationItem = Schema<'UpiVerificationItemDto'>;
export type UpiVerificationResult = Schema<'UpiVerificationResultDto'>;

export const upiVerificationKeys = {
  all: (businessId: string) => ['biz', businessId, 'upi-to-verify'] as const,
  list: (businessId: string, status: 'unverified' | 'verified' | 'disputed') =>
    ['biz', businessId, 'upi-to-verify', status] as const,
};

/** UPI a till recorded offline (MANAGER+). Never persisted on the device. */
export async function fetchUpiToVerify(
  client: PolicyClient,
  businessId: string,
  status: 'unverified' | 'verified' | 'disputed' = 'unverified',
): Promise<UpiVerificationList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/payments/upi-to-verify', {
      params: { path: { businessId }, query: { status } },
    }),
  );
}

/** The UPI arrived: `verified`. */
export async function confirmUpiPayment(
  client: PolicyClient,
  businessId: string,
  paymentId: string,
): Promise<UpiVerificationResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/payments/upi-to-verify/{paymentId}/confirm', {
      params: { path: { businessId, paymentId } },
    }),
  );
}

/** The UPI never arrived: `disputed`; the order's balance is due again. */
export async function disputeUpiPayment(
  client: PolicyClient,
  businessId: string,
  paymentId: string,
  note?: string,
): Promise<UpiVerificationResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/payments/upi-to-verify/{paymentId}/dispute', {
      params: { path: { businessId, paymentId } },
      body: note ? { note } : {},
    }),
  );
}
