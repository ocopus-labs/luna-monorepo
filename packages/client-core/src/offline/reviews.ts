import { unwrap, type Schema } from '@ocopus/contract';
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

/** What each flag means for a manager (§4.8), in plain words. */
export const OFFLINE_FLAG_TEXT: Readonly<Record<OfflineFlag, { title: string; action: string }>> = {
  repriced: {
    title: 'Re-priced',
    action: "The till's price didn't match the menu; the server's price stands.",
  },
  priced_from_offline_menu: {
    title: 'Priced from the earlier menu',
    action: 'Sold at the price the till had. No action needed.',
  },
  oversold: { title: 'Sold over stock', action: 'Check the stock count for these items.' },
  sold_while_unavailable: {
    title: 'Sold while marked sold out',
    action: 'The kitchen may have made it anyway. Check with them.',
  },
  item_deleted: {
    title: 'Item since deleted',
    action: 'Sold from the earlier menu. Check the bill.',
  },
  table_unseatable: {
    title: 'Table out of service',
    action: 'Saved without a table. Seat it from the order if needed.',
  },
  redirected_to_merged_order: {
    title: 'Moved to a merged order',
    action: 'Items or payments went to the order it was merged into.',
  },
  discount_over_offline_cap: {
    title: 'Discount over the offline limit',
    action: 'Check who gave or approved it and why.',
  },
  offline_approval_refused: {
    title: 'Approval not accepted',
    action:
      'The till named an approver who wasn’t a manager in its offline grant. It was applied anyway; check the device and who did it.',
  },
  cash_over_offline_cap: {
    title: 'Over the offline limit',
    action: 'More cash, card and UPI than this till may take offline. Check who took it.',
  },
  overpaid_offline: {
    title: 'More cash than the bill',
    action: 'The guest may be owed money. Refund from the order if so.',
  },
  plan_limit_exceeded: {
    title: 'Over the plan’s bills',
    action: 'Recorded anyway. Consider a bigger plan.',
  },
  late_cash: {
    title: 'Cash outside a drawer session',
    action: 'Add it to the next drawer count.',
  },
  upi_unverified: {
    title: 'UPI not verified',
    action: 'Check it arrived in Payments › UPI to verify.',
  },
  upi_over_offline_cap: {
    title: 'UPI over the offline limit',
    action: 'One UPI payment above the offline limit. Check it arrived.',
  },
  upi_disputed: {
    title: 'UPI not received',
    action: 'The balance is due again. Collect it from the guest.',
  },
  offline_price_adjustment: {
    title: 'Price difference written off',
    action: 'The guest paid the till’s bill; the server’s higher price was written off.',
  },
  chain_broken: {
    title: 'Till records out of order',
    action: 'Commands on this till were missing or edited. Check the device.',
  },
  clock_suspect: {
    title: 'Till clock looked wrong',
    action: 'Check the device date and time; the current tax rates were used.',
  },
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
