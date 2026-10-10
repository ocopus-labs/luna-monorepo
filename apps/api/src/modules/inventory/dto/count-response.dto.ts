/**
 * Response shapes for counts, variance and wastage (inventory-brief §5.4–5.6,
 * BE-INV-20 phase B). Quantities are decimal strings in the item's base unit;
 * money is a decimal string. The server leaves fields out by role:
 *  - STAFF never get a cost or value field (D19);
 *  - STAFF on a blind count never get expected, usage, band or variance (D13).
 */
import type {
  BaseUnit,
  StockCountStatus,
  StockCountType,
  ToleranceGroup,
} from '@ocopus/domain';
import { InventoryItemUnitDto } from './inventory-response.dto';

export class StockCountScopeResponseDto {
  categories?: string[];
  itemIds?: string[];
  notCountedDays?: number;
}

export class StockCountSummaryDto {
  id: string;
  number: number;
  type: StockCountType;
  status: StockCountStatus;
  blind: boolean;
  scope: StockCountScopeResponseDto;
  notes: string | null;
  startedBy: string;
  startedAt: string;
  submittedBy: string | null;
  submittedAt: string | null;
  postedBy: string | null;
  postedAt: string | null;
  cancelledAt: string | null;
  lineCount: number;
  countedCount: number;
  /** Set at post. */
  outsideCount: number | null;
  /** Cost roles only; set at post. */
  varianceValue?: string | null;
}

export class StockCountListResponseDto {
  counts: StockCountSummaryDto[];
  total: number;
}

export class CountEntryPartResponseDto {
  unit: string;
  qty: string;
}

export class StockCountLineDto {
  inventoryItemId: string;
  name: string;
  category: string;
  baseUnit: BaseUnit;
  displayUnit: string;
  units: InventoryItemUnitDto[];
  /** Null = not counted. */
  countedBase: string | null;
  countedEntry: CountEntryPartResponseDto[] | null;
  countedBy: string | null;
  countedAt: string | null;
  /** On hand at countedAt (now, for an uncounted line). Hidden from blind STAFF. */
  expectedBase?: string;
  /** Theoretical usage since the item's previous count. */
  usageBase?: string;
  bandBase?: string;
  tolerancePct?: string;
  toleranceAbsBase?: string;
  toleranceGroup?: ToleranceGroup;
  /** Counted lines only. */
  varianceBase?: string | null;
  withinTolerance?: boolean | null;
  /** Variance as a % of usage (1 dp). */
  variancePctOfUsage?: string | null;
  /** Cost roles only. */
  unitCostBase?: string;
  varianceValue?: string | null;
  reasonCode: string | null;
  note: string | null;
}

export class StockCountTotalsDto {
  lineCount: number;
  countedCount: number;
  uncountedCount: number;
  withinCount: number;
  outsideCount: number;
  /** Cost roles only. */
  withinValue?: string;
  outsideValue?: string;
  varianceValue?: string;
}

export class StockCountDetailDto extends StockCountSummaryDto {
  lines: StockCountLineDto[];
  /** The caller gets expected/variance fields (false: blind STAFF). */
  canSeeExpected: boolean;
  /** Review figures; absent for blind STAFF. */
  totals?: StockCountTotalsDto;
  /**
   * The caller may post it now: MGR+, status counting/submitted, and not a
   * count where they alone entered every out-of-band line while another
   * manager exists (D13).
   */
  canPost: boolean;
  /** Why not, as an error code (COUNT_SELF_APPROVAL, …). */
  postBlockedCode: string | null;
  ownerNotified: boolean;
}

export class StockCountResponseDto {
  count: StockCountDetailDto;
  idempotentReplay?: boolean;
}

export class StockCountLinesSavedDto {
  lines: StockCountLineDto[];
  lineCount: number;
  countedCount: number;
}

// ── Variance report (§5.5) ─────────────────────────────────────────────

export class VarianceRangeDto {
  from: string;
  to: string;
  timeZone: string;
  /** `since_last_count` when the dates were defaulted. */
  preset: 'since_last_count' | 'custom' | 'last_7_days' | 'this_week';
  /** Both ends fall on posted counts: the figures are exact (§5.5). */
  exact: boolean;
}

export class VarianceCountRefDto {
  id: string;
  number: number;
  postedAt: string;
  /** Business-tz date of the post. */
  date: string;
}

/** Sales figures (netSales, lineSales, no-recipe sales) are business-wide even with a category filter. */
export class VarianceFiguresDto {
  /** Σ count variance ₹ (negative = less on the shelf). */
  varianceValue: string;
  /**
   * Taxable net sales (analytics-brief M4): the period's invoices minus its
   * credit notes, before tax, business currency, the same figure food cost
   * % uses. Before analytics phase A this was tax-inclusive net revenue by
   * order creation. Can be negative in a refund-heavy window.
   */
  netSales: string;
  /** Variance ÷ net sales, %; null without sales. */
  variancePctOfSales: string | null;
  varianceTargetPct: number;
  /** |variance %| at or under the target. Null without sales. */
  withinTarget: boolean | null;
  theoreticalCost: string;
  /** Theoretical − variance. */
  actualCost: string;
  wasteValue: string;
  salesWithoutRecipe: string;
  /** Line sales in the period (the coverage base). */
  lineSales: string;
  /** % of line sales whose dish has a recipe; null without sales. */
  recipeCoveragePct: string | null;
}

export class VarianceCategoryDto {
  category: string;
  varianceValue: string;
  theoreticalCost: string;
  /** Variance ÷ theoretical cost, %. */
  pctOfUsage: string | null;
}

export class VarianceWeekDto {
  /** Monday, business tz. */
  weekStart: string;
  theoreticalCost: string;
  actualCost: string;
  varianceValue: string;
}

export class VarianceItemDto {
  inventoryItemId: string;
  name: string;
  category: string;
  baseUnit: BaseUnit;
  displayUnit: string;
  archived: boolean;
  openingBase: string;
  receivedBase: string;
  /** Theoretical (recipe) usage of sales. */
  salesBase: string;
  wasteBase: string;
  /** Removes, adjusts, production. Signed. */
  otherBase: string;
  expectedBase: string;
  /** On hand at the end of the period when the item was counted in it, else null. */
  countedBase: string | null;
  varianceBase: string;
  varianceValue: string;
  /** Variance ÷ sales usage, %. */
  pctOfUsage: string | null;
  /** outside, within, not_counted */
  status: 'outside' | 'within' | 'not_counted';
}

export class NoRecipeSaleDto {
  menuItemId: string | null;
  name: string;
  sales: string;
}

export class VarianceReportDto {
  range: VarianceRangeDto;
  counts: VarianceCountRefDto[];
  figures: VarianceFiguresDto;
  byCategory: VarianceCategoryDto[];
  weekly: VarianceWeekDto[];
  /** Largest |₹| first, at most 500; `itemsTotal` says how many there are. */
  items: VarianceItemDto[];
  itemsTotal: number;
  /** Top dishes sold without a recipe. */
  noRecipe: NoRecipeSaleDto[];
}

// ── Wastage (§5.6) ─────────────────────────────────────────────────────

export class WastageRowDto {
  id: string;
  inventoryItemId: string;
  name: string;
  baseUnit: BaseUnit;
  displayUnit: string;
  /** Positive: how much was thrown away. */
  qtyBase: string;
  reasonCode: string | null;
  note: string | null;
  orderId: string | null;
  orderNumber: string | null;
  performedBy: string;
  performedAt: string;
  /** Cost roles only. */
  value?: string | null;
}

export class WastageReasonDto {
  reasonCode: string;
  count: number;
  /** Cost roles only. */
  value?: string;
}

export class WastageReportDto {
  range: VarianceRangeDto;
  rows: WastageRowDto[];
  total: number;
  byReason: WastageReasonDto[];
  /** Cost roles only. */
  totalValue?: string;
}

// ── Refund restock (BE-INV-19) ─────────────────────────────────────────

export class RestockPartDto {
  inventoryItemId: string;
  name: string;
  baseUnit: BaseUnit;
  displayUnit: string;
  /** Per unit of the order line. */
  qtyBase: string;
}

export class RestockableLineDto {
  orderLineId: string;
  name: string;
  quantity: number;
  /** Already returned to stock by earlier refunds. */
  restockedQty: number;
  maxQty: number;
  /** Every part is a `restockOnReturn` item (retail): tick by default. */
  defaultOn: boolean;
  parts: RestockPartDto[];
}

export class RestockableResponseDto {
  lines: RestockableLineDto[];
}
