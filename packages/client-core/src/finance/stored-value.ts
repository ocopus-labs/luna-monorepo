import { unwrap, type Schema } from '@ocopus/contract';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';

/**
 * RX-48: store credit wallets and gift vouchers. A customer's wallet balance
 * and top-ups, voucher sales (the code comes back once, in the issue
 * response), balance checks by code, voids, replacements and the liability
 * totals (Finance › Gift vouchers). Every figure is the server's. Online
 * only: a top-up or a voucher sale is never captured offline, and the till
 * hides "Store credit" / "Gift voucher" while offline.
 */

export type StoredValueSummary = Schema<'StoredValueSummaryDto'>;
export type WalletBalance = Schema<'WalletBalanceDto'>;
export type WalletStatement = Schema<'WalletStatementDto'>;
export type WalletEntry = Schema<'WalletEntryDto'>;
export type WalletList = Schema<'WalletListResponseDto'>;
export type WalletListItem = Schema<'WalletListItemDto'>;
export type WalletTopUpInput = Schema<'WalletTopUpDto'>;
export type WalletTopUpResult = Schema<'WalletTopUpResponseDto'>;
export type GiftVoucher = Schema<'VoucherDto'>;
export type GiftVoucherDetail = Schema<'VoucherDetailDto'>;
export type GiftVoucherEntry = Schema<'VoucherEntryDto'>;
export type GiftVoucherList = Schema<'VoucherListResponseDto'>;
export type GiftVoucherCheck = Schema<'VoucherCheckDto'>;
export type IssuedGiftVoucher = Schema<'IssuedVoucherDto'>;
export type IssueGiftVoucherInput = Schema<'IssueVoucherDto'>;
export type VoidGiftVoucherInput = Schema<'VoidVoucherDto'>;

export type StoredValueFundingMethod = WalletTopUpInput['method'];
export type GiftVoucherStatusFilter = NonNullable<GiftVoucherListFilters['status']>;

export interface GiftVoucherListFilters {
  readonly status?: 'active' | 'voided' | 'expired' | 'replaced';
  readonly q?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export const storedValueKeys = {
  /** Class C (money held for customers): never persisted on a device. */
  all: (businessId: string) => ['biz', businessId, 'stored-value'] as const,
  summary: (businessId: string) => ['biz', businessId, 'stored-value', 'summary'] as const,
  wallets: (businessId: string, page: { limit?: number; offset?: number } = {}) =>
    ['biz', businessId, 'stored-value', 'wallets', page] as const,
  wallet: (businessId: string, customerId: string) =>
    ['biz', businessId, 'stored-value', 'wallet', customerId] as const,
  statement: (businessId: string, customerId: string) =>
    ['biz', businessId, 'stored-value', 'statement', customerId] as const,
  vouchers: (businessId: string, filters: GiftVoucherListFilters = {}) =>
    ['biz', businessId, 'stored-value', 'vouchers', filters] as const,
  voucher: (businessId: string, voucherId: string) =>
    ['biz', businessId, 'stored-value', 'voucher', voucherId] as const,
} as const;

export async function fetchStoredValueSummary(
  client: PolicyClient,
  businessId: string,
): Promise<StoredValueSummary> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/stored-value/summary', {
      params: { path: { businessId } },
    }),
  );
}

export async function fetchWallets(
  client: PolicyClient,
  businessId: string,
  page: { limit?: number; offset?: number } = {},
): Promise<WalletList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/stored-value/wallets', {
      params: {
        path: { businessId },
        query: { limit: page.limit ?? 50, offset: page.offset ?? 0 },
      },
    }),
  );
}

/** One customer's balance (the till's read; STAFF too). */
export async function fetchWallet(
  client: PolicyClient,
  businessId: string,
  customerId: string,
): Promise<WalletBalance> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/stored-value/wallets/{customerId}', {
      params: { path: { businessId, customerId } },
    }),
  );
}

export async function fetchWalletStatement(
  client: PolicyClient,
  businessId: string,
  customerId: string,
  page: { limit?: number; offset?: number } = {},
): Promise<WalletStatement> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/stored-value/wallets/{customerId}/statement', {
      params: {
        path: { businessId, customerId },
        query: { limit: page.limit ?? 50, offset: page.offset ?? 0 },
      },
    }),
  );
}

/** Money into a customer's wallet (cash needs an open drawer). Keyed once per attempt. */
export async function topUpWallet(
  client: PolicyClient,
  businessId: string,
  customerId: string,
  body: WalletTopUpInput,
): Promise<WalletTopUpResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/stored-value/wallets/{customerId}/top-ups', {
      params: { path: { businessId, customerId } },
      body,
    }),
  );
}

export async function fetchGiftVouchers(
  client: PolicyClient,
  businessId: string,
  filters: GiftVoucherListFilters = {},
): Promise<GiftVoucherList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/stored-value/vouchers', {
      params: {
        path: { businessId },
        query: {
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.q?.trim() ? { q: filters.q.trim() } : {}),
          limit: filters.limit ?? 50,
          offset: filters.offset ?? 0,
        },
      },
    }),
  );
}

export async function fetchGiftVoucher(
  client: PolicyClient,
  businessId: string,
  voucherId: string,
): Promise<GiftVoucherDetail> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/stored-value/vouchers/{voucherId}', {
      params: { path: { businessId, voucherId } },
    }),
  );
}

/** Sell a voucher. `code` is in this response only: show and print it now. */
export async function issueGiftVoucher(
  client: PolicyClient,
  businessId: string,
  body: IssueGiftVoucherInput,
): Promise<IssuedGiftVoucher> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/stored-value/vouchers', {
      params: { path: { businessId } },
      body,
    }),
  );
}

/** A voucher's balance by its code (POST: the code stays out of URLs). */
export async function checkGiftVoucher(
  client: PolicyClient,
  businessId: string,
  code: string,
): Promise<GiftVoucherCheck> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/stored-value/vouchers/check', {
      params: { path: { businessId } },
      body: { code },
    }),
  );
}

export async function voidGiftVoucher(
  client: PolicyClient,
  businessId: string,
  voucherId: string,
  body: VoidGiftVoucherInput,
): Promise<GiftVoucher> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/stored-value/vouchers/{voucherId}/void', {
      params: { path: { businessId, voucherId } },
      body,
    }),
  );
}

/** A new code for a lost one (shown once). */
export async function replaceGiftVoucher(
  client: PolicyClient,
  businessId: string,
  voucherId: string,
  reason: string,
): Promise<IssuedGiftVoucher> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/stored-value/vouchers/{voucherId}/replace', {
      params: { path: { businessId, voucherId } },
      body: { reason },
    }),
  );
}

/** An instant sale's "Store credit" tender (the bill's customer's wallet). */
export function storeCreditTender(amount: number): Schema<'InstantSaleTenderDto'> {
  return { method: 'store_credit', amount };
}

/** An instant sale's "Gift voucher" tender (the typed code; never stored). */
export function giftVoucherTender(
  amount: number,
  voucherCode: string,
): Schema<'InstantSaleTenderDto'> {
  return { method: 'gift_voucher', amount, voucherCode: voucherCode.trim() };
}

/** What a counter sale takes from the wallet and a gift voucher (minor units). */
export interface StoredValueSpendDraft {
  readonly walletMinor: bigint;
  readonly voucher: { readonly code: string; readonly amountMinor: bigint } | null;
}

/**
 * An instant sale's stored-value tenders, first (the server re-checks each
 * balance under its lock): the wallet, then the voucher. None when nothing
 * is taken from either.
 */
export function storedValueTenders(
  draft: StoredValueSpendDraft | null | undefined,
  toAmount: (minor: bigint) => number,
): Schema<'InstantSaleTenderDto'>[] {
  if (!draft) return [];
  const out: Schema<'InstantSaleTenderDto'>[] = [];
  if (draft.walletMinor > 0n) out.push(storeCreditTender(toAmount(draft.walletMinor)));
  if (draft.voucher && draft.voucher.amountMinor > 0n) {
    out.push(giftVoucherTender(toAmount(draft.voucher.amountMinor), draft.voucher.code));
  }
  return out;
}

/**
 * Pay an open bill from store credit or a gift voucher (`POST …/payments`).
 * The key is minted once per attempt and resent on a retry.
 */
export async function recordStoredValuePayment(
  client: PolicyClient,
  businessId: string,
  input:
    | { method: 'store_credit'; orderId: string; amount: number; idempotencyKey: string }
    | {
        method: 'gift_voucher';
        orderId: string;
        amount: number;
        voucherCode: string;
        idempotencyKey: string;
      },
) {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/payments', {
      params: { path: { businessId } },
      body: {
        orderId: input.orderId,
        amount: input.amount,
        method: input.method,
        idempotencyKey: input.idempotencyKey,
        ...(input.method === 'gift_voucher' ? { voucherCode: input.voucherCode.trim() } : {}),
      },
    }),
  );
}

/** The stored-value part of a payment's receipt JSON, when it has one. */
export type StoredValueSpend =
  | { kind: 'wallet'; walletId: string; balanceAfter: number }
  | { kind: 'voucher'; voucherId: string; voucherNumber: string; balanceAfter: number };

export function storedValueOfReceipt(receipt: unknown): StoredValueSpend | null {
  if (!receipt || typeof receipt !== 'object') return null;
  const sv = (receipt as { storedValue?: unknown }).storedValue;
  if (!sv || typeof sv !== 'object') return null;
  const s = sv as Record<string, unknown>;
  const balanceAfter = Number(s.balanceAfter);
  if (!Number.isFinite(balanceAfter)) return null;
  if (s.kind === 'wallet' && typeof s.walletId === 'string') {
    return { kind: 'wallet', walletId: s.walletId, balanceAfter };
  }
  if (
    s.kind === 'voucher' &&
    typeof s.voucherId === 'string' &&
    typeof s.voucherNumber === 'string'
  ) {
    return {
      kind: 'voucher',
      voucherId: s.voucherId,
      voucherNumber: s.voucherNumber,
      balanceAfter,
    };
  }
  return null;
}

/** After a top-up, a voucher sale, a void or a stored-value payment. */
export function invalidateStoredValue(queryClient: QueryClient, businessId: string): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: storedValueKeys.all(businessId) });
}
