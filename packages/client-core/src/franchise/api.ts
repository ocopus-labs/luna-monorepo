import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import type { PnlCompare } from '../finance/books';
import {
  parseBrandHome,
  parseBrandList,
  parseBrandOutlets,
  parseCreatedBrand,
  type BrandHome,
  type BrandOutlet,
  type BrandSummary,
  type HqPeriod,
  type HqStockBy,
} from './model';

/**
 * RX-38 Brand HQ web (franchise-plan §5, F6a). The HQ reads (RX-37,
 * `GET /franchise/:id/hq/…`) are typed by the contract; the brand routes
 * that predate response DTOs are parsed in `./model`. Every read is scoped
 * by the API's `hqScope` (area managers see their outlets; uncovered outlets
 * come back by name only), so the client never names an outlet id it wasn't
 * given.
 */

export type HqToday = Schema<'FranchiseCompareDto'>;
export type HqComparison = Schema<'FranchiseCompareDto'>;
export type HqCompareCurrency = Schema<'FranchiseCompareCurrencyDto'>;
export type HqCompareOutlet = Schema<'FranchiseCompareOutletDto'>;
export type HqSalesFigures = Schema<'FranchiseSalesFiguresDto'>;
export type HqChange = Schema<'FranchiseChangeDto'>;
export type HqUncoveredOutlet = Schema<'FranchiseUncoveredOutletDto'>;
export type HqCoverage = Schema<'FranchiseCoverageSummaryDto'>;
export type HqStock = Schema<'HqStockDto'>;
export type HqStockRow = Schema<'HqStockRowDto'>;
export type HqStockCell = Schema<'HqStockCellDto'>;
export type HqStockOutlet = Schema<'HqStockOutletDto'>;
export type HqStockMoney = Schema<'HqStockMoneyDto'>;

export interface HqStockQuery {
  readonly by: HqStockBy;
  readonly variants?: boolean;
  readonly q?: string;
  readonly after?: string;
  readonly limit?: number;
}

/**
 * Keys under `franchise:<id>`, memory only and short-lived (class C in the
 * read-class table: HQ figures are money).
 */
export const hqKeys = {
  all: (franchiseId: string) => ['franchise', franchiseId] as const,
  /** Every HQ report of the brand (invalidate after an outlet joins or leaves). */
  reports: (franchiseId: string) => ['franchise', franchiseId, 'hq'] as const,
  today: (franchiseId: string) => ['franchise', franchiseId, 'hq', 'today'] as const,
  compare: (franchiseId: string, period: HqPeriod) =>
    ['franchise', franchiseId, 'hq', 'compare', period] as const,
  stock: (franchiseId: string, by: HqStockBy, variants: boolean, q: string) =>
    ['franchise', franchiseId, 'hq', 'stock', by, variants, q] as const,
  /** RX-43: low / over the reorder levels, out of stock, coming in. */
  stockHealth: (franchiseId: string) => ['franchise', franchiseId, 'hq', 'stock-health'] as const,
  transfers: (franchiseId: string, query: HqTransfersQuery) =>
    [
      'franchise',
      franchiseId,
      'hq',
      'transfers',
      query.state,
      query.days,
      query.offset ?? 0,
    ] as const,
  purchasing: (franchiseId: string) => ['franchise', franchiseId, 'hq', 'purchasing'] as const,
  /** RX-45: the balance sheet from the outlets' journals. */
  balanceSheet: (franchiseId: string, asOf: string | null) =>
    ['franchise', franchiseId, 'hq', 'balance-sheet', asOf ?? ''] as const,
  /** RX-44: profit and loss from the outlets' journals. */
  profitAndLoss: (franchiseId: string, q: HqPnlQuery) =>
    [
      'franchise',
      franchiseId,
      'hq',
      'profit-and-loss',
      q.from ?? '',
      q.to ?? '',
      q.compare ?? '',
    ] as const,
} as const;

// ── RX-43: HQ transfers, purchasing, stock health ─────────────────────

export type HqTransfers = Schema<'HqTransfersDto'>;
export type HqTransferRow = Schema<'HqTransferRowDto'>;
export type HqTransferOutlet = Schema<'HqTransferOutletDto'>;
export type HqTransferCurrency = Schema<'HqTransferCurrencyDto'>;
export type HqTransitAgeing = Schema<'HqTransitAgeingDto'>;
export type HqTransferState = HqTransfers['state'];
export type HqOutletLink = Schema<'HqOutletLinkDto'>;
export type HqPurchasing = Schema<'HqPurchasingDto'>;
export type HqPurchasingOutlet = Schema<'HqPurchasingOutletDto'>;
export type HqPurchasingCurrency = Schema<'HqPurchasingCurrencyDto'>;
export type HqPayableAgeing = Schema<'HqPayableAgeingDto'>;
export type HqStockHealth = Schema<'HqStockHealthDto'>;
export type HqStockHealthOutlet = Schema<'HqStockHealthOutletDto'>;

export const HQ_TRANSFER_STATES = [
  'open',
  'requested',
  'in_transit',
  'received',
  'discrepancy',
] as const satisfies readonly HqTransferState[];
/** Received / discrepancy windows the HQ screen offers (local days). */
export const HQ_TRANSFER_WINDOWS = [7, 30, 92] as const;
export const HQ_TRANSFER_PAGE = 50;

export interface HqTransfersQuery {
  readonly state: HqTransferState;
  readonly days: number;
  readonly offset?: number;
  readonly limit?: number;
}

/** A URL `state` value, or `open`. */
export function hqTransferStateFrom(v: string | null | undefined): HqTransferState {
  return (HQ_TRANSFER_STATES as readonly string[]).includes(v ?? '')
    ? (v as HqTransferState)
    : 'open';
}

/** A URL `days` value, or 30. */
export function hqTransferDaysFrom(v: string | null | undefined): number {
  const n = Number(v);
  return (HQ_TRANSFER_WINDOWS as readonly number[]).includes(n) ? n : 30;
}

export async function fetchHqTransfers(
  client: PolicyClient,
  id: string,
  query: HqTransfersQuery,
): Promise<HqTransfers> {
  const q: { state: HqTransferState; days: number; offset?: number; limit?: number } = {
    state: query.state,
    days: query.days,
  };
  if (query.offset) q.offset = query.offset;
  q.limit = query.limit ?? HQ_TRANSFER_PAGE;
  return (
    await unwrap(
      client.api.GET('/api/v1/franchise/{id}/hq/transfers', {
        params: { path: { id }, query: q },
      }),
    )
  ).transfers;
}

export async function fetchHqPurchasing(client: PolicyClient, id: string): Promise<HqPurchasing> {
  return (await unwrap(client.api.GET('/api/v1/franchise/{id}/hq/purchasing', fid(id)))).purchasing;
}

export async function fetchHqStockHealth(client: PolicyClient, id: string): Promise<HqStockHealth> {
  return (await unwrap(client.api.GET('/api/v1/franchise/{id}/hq/stock-health', fid(id))))
    .stockHealth;
}

// ── RX-44: HQ profit and loss ─────────────────────────────────────────

export type HqPnl = Schema<'HqPnlDto'>;
export type HqPnlOutlet = Schema<'HqPnlOutletDto'>;
export type HqPnlCurrency = Schema<'HqPnlCurrencyDto'>;
export type HqPnlRow = Schema<'HqPnlRowDto'>;
export type HqPnlTotals = Schema<'HqPnlTotalsDto'>;

/** No range = this month to today on the brand's clock (the server decides). */
export interface HqPnlQuery {
  readonly from?: string | null;
  readonly to?: string | null;
  readonly compare?: PnlCompare | null;
}

function hqPnlParams(id: string, q: HqPnlQuery) {
  return {
    params: {
      path: { id },
      query: {
        ...(q.from && q.to ? { from: q.from, to: q.to } : {}),
        ...(q.compare ? { compare: q.compare } : {}),
      },
    },
  };
}

export async function fetchHqProfitAndLoss(
  client: PolicyClient,
  id: string,
  q: HqPnlQuery,
): Promise<HqPnl> {
  return (
    await unwrap(client.api.GET('/api/v1/franchise/{id}/hq/profit-and-loss', hqPnlParams(id, q)))
  ).profitAndLoss;
}

/** The HQ P&L as CSV (one block per currency); each download is audited at the outlets in it. */
export async function exportHqProfitAndLossCsv(
  client: PolicyClient,
  id: string,
  q: HqPnlQuery,
): Promise<Blob> {
  return (await unwrap(
    client.api.GET('/api/v1/franchise/{id}/hq/profit-and-loss/export', {
      ...hqPnlParams(id, q),
      parseAs: 'blob',
    }) as never,
  )) as Blob;
}

// ── RX-45: HQ balance sheet ───────────────────────────────────────────

export type HqBalanceSheet = Schema<'HqBalanceSheetDto'>;
export type HqBalanceSheetOutlet = Schema<'HqBalanceSheetOutletDto'>;
export type HqBalanceSheetCurrency = Schema<'HqBalanceSheetCurrencyDto'>;
export type HqBalanceSheetRow = Schema<'HqBalanceSheetRowDto'>;

const hqBsParams = (id: string, asOf: string | null) => ({
  params: { path: { id }, query: asOf ? { asOf } : {} },
});

/** No date = today on the brand's clock (the server decides). */
export async function fetchHqBalanceSheet(
  client: PolicyClient,
  id: string,
  asOf: string | null,
): Promise<HqBalanceSheet> {
  return (
    await unwrap(client.api.GET('/api/v1/franchise/{id}/hq/balance-sheet', hqBsParams(id, asOf)))
  ).balanceSheet;
}

/** The HQ balance sheet as CSV; each download is audited at the outlets in it. */
export async function exportHqBalanceSheetCsv(
  client: PolicyClient,
  id: string,
  asOf: string | null,
): Promise<Blob> {
  return (await unwrap(
    client.api.GET('/api/v1/franchise/{id}/hq/balance-sheet/export', {
      ...hqBsParams(id, asOf),
      parseAs: 'blob',
    }) as never,
  )) as Blob;
}

const fid = (id: string) => ({ params: { path: { id } } });

// ── Brands ──────────────────────────────────────────────────────────────

export async function fetchBrands(client: PolicyClient): Promise<BrandSummary[]> {
  return parseBrandList(await unwrap(client.api.GET('/api/v1/franchise')));
}

/** 403 `FRANCHISE_ACCESS_DENIED` / `FRANCHISE_INACTIVE`, 404 for an unknown slug. */
export async function fetchBrandBySlug(client: PolicyClient, slug: string): Promise<BrandHome> {
  return parseBrandHome(
    await unwrap(client.api.GET('/api/v1/franchise/slug/{slug}', { params: { path: { slug } } })),
  );
}

/**
 * Starts a draft brand (RX-35 `draft: true`): the wizard resumes it until
 * it has an outlet and is finished. Founding needs a business on Enterprise
 * (403 `FEATURE_NOT_IN_PLAN`).
 */
export async function createDraftBrand(
  client: PolicyClient,
  input: { name: string; description?: string },
): Promise<BrandSummary> {
  const body = {
    name: input.name,
    ...(input.description ? { description: input.description } : {}),
    draft: true,
  };
  return parseCreatedBrand(await unwrap(client.api.POST('/api/v1/franchise', { body })));
}

/** `FRANCHISE_NO_OUTLETS` until an outlet is in. */
export async function completeBrand(client: PolicyClient, id: string): Promise<BrandSummary> {
  return parseCreatedBrand(
    await unwrap(client.api.POST('/api/v1/franchise/{id}/complete', fid(id))),
  );
}

export async function fetchBrandOutlets(client: PolicyClient, id: string): Promise<BrandOutlet[]> {
  return parseBrandOutlets(
    await unwrap(client.api.GET('/api/v1/franchise/{id}/businesses', fid(id))),
  );
}

/** A business the caller owns joins as a company outlet. */
export async function addOwnedOutlet(
  client: PolicyClient,
  id: string,
  businessId: string,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/franchise/{id}/businesses', {
      ...fid(id),
      body: { businessId },
    }),
  );
}

// ── HQ reports (RX-37) ──────────────────────────────────────────────────

/** Today on each outlet's clock vs the same weekday last week, up to now. */
export async function fetchHqToday(client: PolicyClient, id: string): Promise<HqToday> {
  return (await unwrap(client.api.GET('/api/v1/franchise/{id}/hq/today', fid(id)))).today;
}

export async function fetchHqCompare(
  client: PolicyClient,
  id: string,
  period: HqPeriod,
): Promise<HqComparison> {
  return (
    await unwrap(
      client.api.GET('/api/v1/franchise/{id}/hq/compare', {
        params: { path: { id }, query: { period } },
      }),
    )
  ).comparison;
}

export async function fetchHqStock(
  client: PolicyClient,
  id: string,
  query: HqStockQuery,
): Promise<HqStock> {
  const q: { by: HqStockBy; variants?: boolean; q?: string; after?: string; limit?: number } = {
    by: query.by,
  };
  if (query.by === 'style' && query.variants) q.variants = true;
  if (query.q) q.q = query.q;
  if (query.after) q.after = query.after;
  if (query.limit) q.limit = query.limit;
  return (
    await unwrap(
      client.api.GET('/api/v1/franchise/{id}/hq/stock', { params: { path: { id }, query: q } }),
    )
  ).stock;
}

// ── RX-42: outlets, join codes, team, activity, settings ───────────────

export type HqMember = Schema<'HqMemberDto'>;
export type HqMemberOutlet = Schema<'HqMemberOutletDto'>;
export type MemberInviteCreated = Schema<'MemberInviteCreatedDto'>;
export type MemberInviteRow = Schema<'MemberInviteRowDto'>;
export type MemberInviteConsent = Schema<'MemberInviteConsentDto'>;
export type MemberInviteAccepted = Schema<'MemberInviteAcceptedDto'>;
export type HqActivity = Schema<'HqActivityResponseDto'>;
export type HqActivityEntry = Schema<'HqActivityEntryDto'>;
export type HqChainStatus = Schema<'HqActivityVerifyDto'>;
export type JoinCodeCreated = Schema<'JoinCodeCreatedDto'>;
export type JoinCodeRow = Schema<'JoinCodeRowDto'>;

/** Brand admin keys: names, ids and roles (no money), still memory-only. */
export const hqAdminKeys = {
  outlets: (franchiseId: string) => ['franchise', franchiseId, 'outlets'] as const,
  joinCodes: (franchiseId: string) => ['franchise', franchiseId, 'join-codes'] as const,
  /** Businesses the caller owns that could join (the add-outlet dialog). */
  candidates: (franchiseId: string) => ['franchise', franchiseId, 'candidates'] as const,
  team: (franchiseId: string) => ['franchise', franchiseId, 'team'] as const,
  invites: (franchiseId: string) => ['franchise', franchiseId, 'invites'] as const,
  activity: (franchiseId: string, page: number) =>
    ['franchise', franchiseId, 'activity', page] as const,
} as const;

/** Rows per Activity page. */
export const HQ_ACTIVITY_PAGE = 50;
/** The API reads at most offset 10 000: the last page HQ can open. */
export const HQ_ACTIVITY_MAX_PAGE = Math.floor(10_000 / HQ_ACTIVITY_PAGE);

/**
 * Create an outlet linked to the brand: the setup wizard in franchise mode.
 * ML-3: `warehouse` opens the warehouse step set (no POS, catalog or tables);
 * the wizard sends `businessKind: 'warehouse'` through the same franchise
 * create path, the only one the API accepts it on.
 */
export function createOutletHref(brandId: string, kind: 'store' | 'warehouse' = 'store'): string {
  const base = `/business/setup?franchise=${encodeURIComponent(brandId)}`;
  return kind === 'warehouse' ? `${base}&kind=warehouse` : base;
}

/** Unlink an outlet: it keeps working on its own; brand items go. */
export async function removeBrandOutlet(
  client: PolicyClient,
  id: string,
  businessId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/franchise/{id}/businesses/{businessId}', {
      params: { path: { id, businessId } },
    }),
  );
}

export async function createJoinCode(
  client: PolicyClient,
  id: string,
  hqAccess: 'console' | 'manager',
): Promise<JoinCodeCreated> {
  return (
    await unwrap(
      client.api.POST('/api/v1/franchise/{id}/join-codes', { ...fid(id), body: { hqAccess } }),
    )
  ).joinCode;
}

export async function fetchJoinCodes(client: PolicyClient, id: string): Promise<JoinCodeRow[]> {
  return (await unwrap(client.api.GET('/api/v1/franchise/{id}/join-codes', fid(id)))).joinCodes;
}

export async function revokeJoinCode(
  client: PolicyClient,
  id: string,
  inviteId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/franchise/{id}/join-codes/{inviteId}', {
      params: { path: { id, inviteId } },
    }),
  );
}

/** The roster as the caller may see it (the server narrows it). */
export async function fetchHqTeam(client: PolicyClient, id: string): Promise<HqMember[]> {
  return (await unwrap(client.api.GET('/api/v1/franchise/{id}/staff', fid(id)))).staff;
}

export async function createMemberInvite(
  client: PolicyClient,
  id: string,
  body: { email: string; role: string; businessIds?: string[] },
): Promise<MemberInviteCreated> {
  return (await unwrap(client.api.POST('/api/v1/franchise/{id}/invites', { ...fid(id), body })))
    .invite;
}

export async function fetchMemberInvites(
  client: PolicyClient,
  id: string,
): Promise<MemberInviteRow[]> {
  return (await unwrap(client.api.GET('/api/v1/franchise/{id}/invites', fid(id)))).invites;
}

export async function revokeMemberInvite(
  client: PolicyClient,
  id: string,
  inviteId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/franchise/{id}/invites/{inviteId}', {
      params: { path: { id, inviteId } },
    }),
  );
}

export async function previewMemberInvite(
  client: PolicyClient,
  code: string,
): Promise<MemberInviteConsent> {
  return (await unwrap(client.api.POST('/api/v1/franchise/invites/preview', { body: { code } })))
    .consent;
}

export async function acceptMemberInvite(
  client: PolicyClient,
  code: string,
): Promise<MemberInviteAccepted> {
  return (await unwrap(client.api.POST('/api/v1/franchise/invites/accept', { body: { code } })))
    .member;
}

/** Change a member's role or status (`inactive` suspends, `active` restores). */
export async function updateHqMember(
  client: PolicyClient,
  id: string,
  userId: string,
  body: { role?: string; status?: 'active' | 'inactive' },
): Promise<void> {
  await unwrap(
    client.api.PATCH('/api/v1/franchise/{id}/staff/{userId}', {
      params: { path: { id, userId } },
      body,
    }),
  );
}

export async function setHqMemberOutlets(
  client: PolicyClient,
  id: string,
  userId: string,
  businessIds: string[],
): Promise<void> {
  await unwrap(
    client.api.PUT('/api/v1/franchise/{id}/staff/{userId}/outlets', {
      params: { path: { id, userId } },
      body: { businessIds },
    }),
  );
}

export async function removeHqMember(
  client: PolicyClient,
  id: string,
  userId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/franchise/{id}/staff/{userId}', {
      params: { path: { id, userId } },
    }),
  );
}

export async function fetchHqActivity(
  client: PolicyClient,
  id: string,
  page: number,
): Promise<HqActivity> {
  const offset = Math.min(Math.max(0, page), HQ_ACTIVITY_MAX_PAGE) * HQ_ACTIVITY_PAGE;
  return unwrap(
    client.api.GET('/api/v1/franchise/{id}/activity', {
      params: { path: { id }, query: { limit: HQ_ACTIVITY_PAGE, offset } },
    }),
  );
}

export async function verifyHqActivity(client: PolicyClient, id: string): Promise<HqChainStatus> {
  return (await unwrap(client.api.POST('/api/v1/franchise/{id}/activity/verify', fid(id)))).chain;
}

export async function renameBrand(client: PolicyClient, id: string, name: string): Promise<void> {
  await unwrap(client.api.PATCH('/api/v1/franchise/{id}', { ...fid(id), body: { name } }));
}

/** Founder only: every outlet is unlinked and keeps working on its own. */
export async function deleteBrand(client: PolicyClient, id: string): Promise<void> {
  await unwrap(client.api.DELETE('/api/v1/franchise/{id}', fid(id)));
}
