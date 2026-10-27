import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { AnalyticsRangeDto, AnalyticsRangeQueryDto } from './home.dto';

/**
 * RX-46 retail reports (Reports › Retail): size curve, sell-through, stock
 * ageing, ABC, stock valuation and GMROI for one outlet. Units are stock
 * units; money is in the business currency for anything that uses stock
 * cost (stock is valued in the outlet's own currency), and per currency for
 * revenue (one bucket per currency, never added across). Definitions are in
 * `src/lib/reporting/retail-math.ts` and `retail.ts`.
 */

export const RETAIL_GROUPINGS = ['category', 'style', 'variant'] as const;
export type RetailGrouping = (typeof RETAIL_GROUPINGS)[number];
export const RETAIL_REPORTS = [
  'size-curve',
  'sell-through',
  'ageing',
  'abc',
  'valuation',
  'gmroi',
] as const;
export type RetailReport = (typeof RETAIL_REPORTS)[number];

const ID = /^[A-Za-z0-9_:.-]{1,100}$/;

export class RetailReportQueryDto extends AnalyticsRangeQueryDto {
  /**
   * Rows per category, style or variant (default depends on the report;
   * GMROI groups by category or style, and reads `variant` as style).
   */
  @IsOptional()
  @IsIn([...RETAIL_GROUPINGS])
  by?: RetailGrouping;

  /** One catalog category id. */
  @IsOptional()
  @IsString()
  @Matches(ID, { message: 'category must be an id' })
  category?: string;

  /** One collection (catalog group) id: the season filter. */
  @IsOptional()
  @IsString()
  @Matches(ID, { message: 'collection must be an id' })
  collection?: string;

  /** One style (catalog item id): the size curve's style. */
  @IsOptional()
  @IsString()
  @Matches(ID, { message: 'item must be an id' })
  item?: string;

  /** Variant axis key for the size curve (default `size`). */
  @IsOptional()
  @IsString()
  @Matches(/^[a-z][a-z0-9_]{0,30}$/, { message: 'axis must be an axis key' })
  axis?: string;

  /** Ageing bucket edges in days, ascending (default `30,60,90,180,365`). */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  @Matches(/^\d{1,4}(,\d{1,4}){0,7}$/, {
    message: 'edges must be like 30,60,90',
  })
  edges?: string;

  /** ABC measure: net revenue (default) or gross margin. */
  @IsOptional()
  @IsIn(['revenue', 'margin'])
  measure?: 'revenue' | 'margin';

  /** ABC: cumulative % that is class A (default 80). */
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,3}(\.\d{1,2})?$/, { message: 'a must be a percentage' })
  a?: string;

  /** ABC: the next % that is class B (default 15). */
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,3}(\.\d{1,2})?$/, { message: 'b must be a percentage' })
  b?: string;
}

export class RetailExportQueryDto extends RetailReportQueryDto {
  @IsIn([...RETAIL_REPORTS])
  report: RetailReport;
}

/** A grouping row's identity. */
export class RetailRowKeyDto {
  /** Category id, style (catalog item) id, variant id, or `stock:`/`sku:` keys for unlinked stock. */
  key: string;
  name: string;
  /** Style code (styles) or SKU (variants); null otherwise. */
  code: string | null;
  /** False for stock not linked to a catalog style (counted under its own stock category / SKU). */
  linked: boolean;
}

export class RetailBaseDto {
  asOf: string;
  /** The business currency: stock is valued in it. */
  currency: string;
  by: RetailGrouping;
}

// ── Options ────────────────────────────────────────────────────────────

export class RetailOptionDto {
  id: string;
  name: string;
}

export class RetailStyleOptionDto {
  id: string;
  name: string;
  styleCode: string | null;
  categoryId: string;
}

export class RetailOptionsResponseDto {
  categories: RetailOptionDto[];
  /** Catalog groups, used as collections / seasons. */
  collections: RetailOptionDto[];
  /** Live styles with variants on the size axis. */
  styles: RetailStyleOptionDto[];
}

// ── Valuation ──────────────────────────────────────────────────────────

export class RetailValuationRowDto extends RetailRowKeyDto {
  /** Stock items in the row. */
  items: number;
  onHand: number;
  /** Σ round(max(on hand, 0) × WAC, 2). */
  value: number;
  /** Items below zero on hand (valued at 0). */
  negativeItems: number;
}

export class RetailValuationParityDto {
  /** Σ row values: the valuation at WAC. */
  valuation: number;
  /** Σ stock ledger movement values (perpetual stock value). */
  stockLedger: number;
  /** Books "Stock in hand" balance through today; null when the books aren't kept. */
  books: number | null;
  /** valuation − stockLedger (per-row rounding of WAC; negative stock valued at 0). */
  ledgerDifference: number;
  /**
   * Stock items whose valuation differs from their own movements by 1 or
   * more: stock typed in or imported without a movement, or stock below zero
   * valued at 0. `offLedgerDifference` is Σ (valuation − ledger) over them.
   */
  offLedgerItems: number;
  offLedgerDifference: number;
  /** ledgerDifference − offLedgerDifference: per-row rounding of the WAC. */
  roundingDifference: number;
  /** stockLedger − books; null without books. Non-zero while documents wait for the projector. */
  booksDifference: number | null;
  /** Accounting documents not yet projected into the books. */
  pendingDocuments: number;
  /** True when the filters cover every stock item (parity is only meaningful then). */
  complete: boolean;
}

export class RetailValuationResponseDto extends RetailBaseDto {
  rows: RetailValuationRowDto[];
  /** Rows before the cap. */
  count: number;
  totalItems: number;
  totalOnHand: number;
  totalValue: number;
  parity: RetailValuationParityDto;
}

// ── Ageing ─────────────────────────────────────────────────────────────

export class RetailAgeingRowDto extends RetailRowKeyDto {
  onHand: number;
  value: number;
  /** Units per bucket, `buckets` order. */
  bucketQty: number[];
  /** Value per bucket at WAC, `buckets` order. */
  bucketValue: number[];
  /** Units older than every receipt on record. */
  unknownQty: number;
  unknownValue: number;
  /** Age of the oldest unit with a receipt date, days. */
  oldestDays: number | null;
}

export class RetailAgeingResponseDto extends RetailBaseDto {
  /** Bucket keys: `0-30`, `31-60`, …, `366+`. */
  buckets: string[];
  edges: number[];
  rows: RetailAgeingRowDto[];
  total: RetailAgeingRowDto;
}

// ── Sell-through ───────────────────────────────────────────────────────

export class RetailSellThroughRowDto extends RetailRowKeyDto {
  /** On hand at the start of the period (an item below zero counts as 0). */
  opening: number;
  received: number;
  /** Sold less voids and restocked returns. */
  sold: number;
  /** On hand at the end of the period. */
  closing: number;
  /** sold ÷ (opening + received), 4 dp; null when nothing was available. */
  sellThrough: number | null;
}

export class RetailSellThroughResponseDto extends RetailBaseDto {
  range: AnalyticsRangeDto;
  rows: RetailSellThroughRowDto[];
  /** Rows before the cap. */
  count: number;
  total: RetailSellThroughRowDto;
}

// ── GMROI ──────────────────────────────────────────────────────────────

export class RetailGmroiRowDto extends RetailRowKeyDto {
  /**
   * Sales after line discounts (line value − line discounts and scheme
   * shares, excl. tax; before bill-level discounts and refunds), by invoice
   * time, business currency, styles with their own stock items only.
   * Cost of sales is by stock movement time.
   */
  revenue: number;
  /** Cost of sales at WAC (stock ledger). */
  cogs: number;
  margin: number;
  marginPct: number | null;
  openingValue: number;
  closingValue: number;
  /** (opening + closing) ÷ 2. */
  averageInventory: number;
  /** margin ÷ average inventory for the period, 4 dp. */
  gmroi: number | null;
  /** The period GMROI × 365 ÷ days. */
  gmroiAnnualised: number | null;
}

export class RetailGmroiResponseDto extends RetailBaseDto {
  range: AnalyticsRangeDto;
  days: number;
  rows: RetailGmroiRowDto[];
  count: number;
  total: RetailGmroiRowDto;
  /** Sales in other currencies, left out (stock is valued in the business currency). */
  otherCurrencies: string[];
  /**
   * Sales left out because their style has no stock item of its own (a
   * service, a kit): no cost to set against them.
   */
  unmatchedRevenue: number;
}

// ── ABC ────────────────────────────────────────────────────────────────

export class RetailAbcRowDto extends RetailRowKeyDto {
  rank: number;
  value: number;
  units: number;
  share: number;
  cumulative: number;
  abc: 'A' | 'B' | 'C';
}

export class RetailAbcClassDto {
  abc: 'A' | 'B' | 'C';
  count: number;
  value: number;
  share: number;
}

export class RetailAbcCurrencyDto {
  currency: string;
  rows: RetailAbcRowDto[];
  /** Rows before the cap. */
  count: number;
  classes: RetailAbcClassDto[];
  total: number;
}

export class RetailAbcResponseDto extends RetailBaseDto {
  range: AnalyticsRangeDto;
  measure: 'revenue' | 'margin';
  thresholds: RetailAbcThresholdsDto;
  /** Revenue: one bucket per currency; margin: the business currency only. */
  currencies: RetailAbcCurrencyDto[];
}

export class RetailAbcThresholdsDto {
  a: number;
  b: number;
  c: number;
}

// ── Size curve ─────────────────────────────────────────────────────────

export class RetailSizeRowDto {
  size: string;
  sold: number;
  onHand: number;
  soldShare: number | null;
  stockShare: number | null;
  /** stockShare − soldShare, percentage points: above 0 = more stock than sales. */
  gapPts: number | null;
}

export class RetailSizeCurveResponseDto {
  asOf: string;
  range: AnalyticsRangeDto;
  axis: string;
  /** The style or category the curve is for (null = every sized style). */
  item: RetailOptionDto | null;
  category: RetailOptionDto | null;
  rows: RetailSizeRowDto[];
  totalSold: number;
  totalOnHand: number;
  /** Units sold / on hand of variants without a value on the axis. */
  unsizedSold: number;
  unsizedOnHand: number;
}
