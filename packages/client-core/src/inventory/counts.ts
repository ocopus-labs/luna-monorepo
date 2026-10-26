import { unwrap, type Schema } from '@ocopus/contract';
import type { BaseUnit, InventoryCategory } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import { toMilli, unitFactorMilli } from './quantity';

/**
 * Inventory phase B (inventory-brief §5.4–5.6): stock counts, the variance
 * report and the wastage log. Every expected, band, variance and ₹ figure is
 * the server's; the client only previews what a typed entry adds up to.
 * STAFF on a blind count get no expected or variance fields at all (D13), and
 * never a cost (D19): a missing field means "don't show it".
 */

export type StockCountSummary = Schema<'StockCountSummaryDto'>;
export type StockCountDetail = Schema<'StockCountDetailDto'>;
export type StockCountLine = Schema<'StockCountLineDto'>;
export type StockCountList = Schema<'StockCountListResponseDto'>;
export type StockCountTotals = Schema<'StockCountTotalsDto'>;
export type StockCountLinesSaved = Schema<'StockCountLinesSavedDto'>;
export type CreateStockCountInput = Schema<'CreateStockCountDto'>;
export type CountLineInput = Schema<'CountLineInputDto'>;
export type CountLineReasonInput = Schema<'CountLineReasonDto'>;
export type VarianceReport = Schema<'VarianceReportDto'>;
export type VarianceItem = Schema<'VarianceItemDto'>;
export type VarianceCategory = Schema<'VarianceCategoryDto'>;
export type VarianceWeek = Schema<'VarianceWeekDto'>;
export type WastageReport = Schema<'WastageReportDto'>;
export type WastageRow = Schema<'WastageRowDto'>;
export type RestockableLine = Schema<'RestockableLineDto'>;
/** RX-12: one scan on a count, and what it landed on. */
export type ScanCountInput = Schema<'ScanStockCountDto'>;
export type StockCountScanResult = Schema<'StockCountScanResponseDto'>;
export type StockCountZoneTally = Schema<'StockCountZoneTallyDto'>;

export interface CountListFilters {
  readonly status?: StockCountSummary['status'];
  readonly limit?: number;
  readonly offset?: number;
}

export interface DateRange {
  readonly from?: string;
  readonly to?: string;
}

/** Keys under `biz:<id>:inventory…`, so any movement invalidates them too. */
export const countKeys = {
  all: (businessId: string) => ['biz', businessId, 'inventory', 'counts'] as const,
  list: (businessId: string, filters: CountListFilters) =>
    ['biz', businessId, 'inventory', 'counts', 'list', filters] as const,
  detail: (businessId: string, id: string) =>
    ['biz', businessId, 'inventory', 'counts', 'detail', id] as const,
  variance: (businessId: string, range: DateRange & { category?: InventoryCategory }) =>
    ['biz', businessId, 'inventory', 'variance', range] as const,
  wastage: (businessId: string, range: DateRange & { offset?: number }) =>
    ['biz', businessId, 'inventory', 'wastage', range] as const,
  restockable: (businessId: string, orderId: string) =>
    ['biz', businessId, 'inventory', 'restock', orderId] as const,
} as const;

const biz = (businessId: string) => ({ businessId });

export async function fetchCounts(
  client: PolicyClient,
  businessId: string,
  filters: CountListFilters = {},
): Promise<StockCountList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/counts', {
      params: {
        path: biz(businessId),
        query: {
          ...(filters.status ? { status: filters.status } : {}),
          limit: String(filters.limit ?? 25),
          offset: String(filters.offset ?? 0),
        },
      },
    }),
  );
}

export async function fetchCount(
  client: PolicyClient,
  businessId: string,
  countId: string,
): Promise<StockCountDetail> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/counts/{countId}', {
      params: { path: { businessId, countId } },
    }),
  );
  return r.count;
}

export async function startCount(
  client: PolicyClient,
  businessId: string,
  body: CreateStockCountInput,
): Promise<StockCountDetail> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory/counts', {
      params: { path: biz(businessId) },
      body,
    }),
  );
  return r.count;
}

export async function saveCountLines(
  client: PolicyClient,
  businessId: string,
  countId: string,
  lines: CountLineInput[],
): Promise<StockCountLinesSaved> {
  return unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/inventory/counts/{countId}/lines', {
      params: { path: { businessId, countId } },
      body: { lines },
    }),
  );
}

/**
 * RX-12: count by scan. One `idempotencyKey` per scan attempt: resend the
 * same key and body when the answer was lost, so the scan counts once.
 */
export async function scanCount(
  client: PolicyClient,
  businessId: string,
  countId: string,
  body: ScanCountInput,
): Promise<StockCountScanResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory/counts/{countId}/scans', {
      params: { path: { businessId, countId } },
      body,
    }),
  );
}

export async function submitCount(
  client: PolicyClient,
  businessId: string,
  countId: string,
): Promise<StockCountDetail> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory/counts/{countId}/submit', {
      params: { path: { businessId, countId } },
    }),
  );
  return r.count;
}

export async function cancelCount(
  client: PolicyClient,
  businessId: string,
  countId: string,
): Promise<StockCountDetail> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory/counts/{countId}/cancel', {
      params: { path: { businessId, countId } },
    }),
  );
  return r.count;
}

export async function postCount(
  client: PolicyClient,
  businessId: string,
  countId: string,
  body: { reasons: CountLineReasonInput[]; idempotencyKey: string },
): Promise<StockCountDetail> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory/counts/{countId}/post', {
      params: { path: { businessId, countId } },
      body,
    }),
  );
  return r.count;
}

export async function fetchVariance(
  client: PolicyClient,
  businessId: string,
  range: DateRange & { category?: InventoryCategory } = {},
): Promise<VarianceReport> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/variance', {
      params: {
        path: biz(businessId),
        query: {
          ...(range.from && range.to ? { from: range.from, to: range.to } : {}),
          ...(range.category ? { category: range.category } : {}),
        },
      },
    }),
  );
}

export async function fetchWastage(
  client: PolicyClient,
  businessId: string,
  range: DateRange & { offset?: number; limit?: number } = {},
): Promise<WastageReport> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/wastage', {
      params: {
        path: biz(businessId),
        query: {
          ...(range.from && range.to ? { from: range.from, to: range.to } : {}),
          limit: String(range.limit ?? 50),
          offset: String(range.offset ?? 0),
        },
      },
    }),
  );
}

export async function fetchRestockable(
  client: PolicyClient,
  businessId: string,
  orderId: string,
): Promise<RestockableLine[]> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/orders/{orderId}/restock', {
      params: { path: { businessId, orderId } },
    }),
  );
  return r.lines;
}

// ── Pure helpers ───────────────────────────────────────────────────────

/** One typed unit entry on the count screen ("2" case, "3.4" kg). */
export interface CountEntryDraft {
  unit: string;
  qty: string;
}

/**
 * What a line's entry adds up to in base units, as a decimal string, for the
 * "= 53.4 kg" hint under the inputs. Null while any part isn't a number or
 * its unit isn't the item's; empty parts are skipped (null if all empty).
 * The server converts again; this never decides a stock figure.
 */
export function countEntryTotal(
  entry: readonly CountEntryDraft[],
  baseUnit: BaseUnit | string,
  units: ReadonlyArray<{ name: string; factorBase: string }> = [],
): string | null {
  let total = 0n;
  let any = false;
  for (const p of entry) {
    if (!p.qty.trim()) continue;
    const q = toMilli(p.qty.trim());
    const f = unitFactorMilli(p.unit, baseUnit, units);
    if (q === null || q < 0n || f === null) return null;
    total += (q * f) / 1000n;
    any = true;
  }
  if (!any) return null;
  return `${total / 1000n}.${(total % 1000n).toString().padStart(3, '0')}`;
}

/** The entry parts to send (empty qty dropped); `[]` clears the line. */
export function countEntryForWire(
  entry: readonly CountEntryDraft[],
): { unit: string; qty: number }[] {
  return entry
    .filter((p) => p.qty.trim() !== '' && toMilli(p.qty.trim()) !== null)
    .map((p) => ({ unit: p.unit, qty: Number(toMilli(p.qty.trim())) / 1000 }));
}

/** The draft an already-counted line starts from. */
export function draftFromLine(
  line: Pick<StockCountLine, 'countedEntry'>,
  defaults: readonly string[],
): CountEntryDraft[] {
  const saved = line.countedEntry ?? [];
  if (saved.length) return saved.map((p) => ({ unit: p.unit, qty: String(p.qty) }));
  return defaults.map((unit) => ({ unit, qty: '' }));
}

/**
 * RX-12: a scan's answer folded into the cached count: its line replaced,
 * the counted tally updated. Other lines stay as they were.
 */
export function withScannedLine(
  detail: StockCountDetail,
  res: Pick<StockCountScanResult, 'line' | 'countedCount'>,
): StockCountDetail {
  return {
    ...detail,
    countedCount: res.countedCount,
    lines: detail.lines.map((l) => (l.inventoryItemId === res.line.inventoryItemId ? res.line : l)),
  };
}

/** Lines grouped by category, in the server's order (category, then name). */
export function groupByCategory<T extends { category: string }>(
  lines: readonly T[],
): { category: string; lines: T[] }[] {
  const out: { category: string; lines: T[] }[] = [];
  for (const l of lines) {
    const last = out[out.length - 1];
    if (last && last.category === l.category) last.lines.push(l);
    else out.push({ category: l.category, lines: [l] });
  }
  return out;
}

/** Review buckets: outside lines need a reason, within lines are absorbed. */
export function reviewBuckets<T extends Pick<StockCountLine, 'countedBase' | 'withinTolerance'>>(
  lines: readonly T[],
): { outside: T[]; within: T[]; uncounted: T[] } {
  const outside: T[] = [];
  const within: T[] = [];
  const uncounted: T[] = [];
  for (const l of lines) {
    if (l.countedBase == null) uncounted.push(l);
    else if (l.withinTolerance === false) outside.push(l);
    else within.push(l);
  }
  return { outside, within, uncounted };
}

/**
 * Outside lines still missing a reason (or `other` without a note), so the
 * Post button can say what's left before the server refuses it.
 */
export function missingReasons(
  outside: ReadonlyArray<Pick<StockCountLine, 'inventoryItemId'>>,
  reasons: Readonly<Record<string, { reasonCode?: string; note?: string } | undefined>>,
): string[] {
  return outside
    .filter((l) => {
      const r = reasons[l.inventoryItemId];
      return !r?.reasonCode || (r.reasonCode === 'other' && !r.note?.trim());
    })
    .map((l) => l.inventoryItemId);
}

/** A decimal-string ₹ figure as a number, only for chart geometry. */
export function chartNumber(value: string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}
