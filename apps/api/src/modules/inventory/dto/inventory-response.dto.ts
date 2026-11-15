/**
 * Response shapes for inventory (inventory-brief §5.1, BE-INV-20), for the
 * OpenAPI document. Quantities are decimal strings in the item's base unit
 * (g, ml, pc); money is a decimal string in the business currency. Cost and
 * value fields are present only for roles that see costs (D19): STAFF get
 * the same shapes without them.
 */
import type {
  BaseUnit,
  InventoryKind,
  StockMovementKind,
  StockCoverState,
  StockStatus,
} from '@ocopus/domain';

export class InventoryItemUnitDto {
  id: string;
  name: string;
  /** Base units in one of it ("Bag" = "25000.000000" g). */
  factorBase: string;
  isPurchaseDefault: boolean;
  isCountDefault: boolean;
}

export class InventoryItemDto {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  barcodeFormat: string | null;
  category: string;
  kind: InventoryKind;
  baseUnit: BaseUnit;
  displayUnit: string;
  units: InventoryItemUnitDto[];
  /** On hand, base units; negative = oversold ("Count needed"). */
  stockBase: string;
  parBase: string;
  status: StockStatus;
  yieldPct: string;
  /** null = the category default. */
  tolerancePct: string | null;
  toleranceAbsBase: string | null;
  trackStock: boolean;
  gatesAvailability: boolean;
  restockOnReturn: boolean;
  trackExpiry: boolean;
  expiryDate: string | null;
  isActive: boolean;
  lastCountedAt: string | null;
  /**
   * Days-of-cover state (CE-8): `none` without recipe usage in 14 days,
   * `short_history` with under 3 days of it (too soon to say), `days` with
   * a figure in `daysLeft`.
   */
  coverState: StockCoverState;
  /** Average daily recipe usage over the days observed (base units); null unless `coverState` is `days`. */
  dailyUsageBase: string | null;
  /** On hand ÷ daily usage, rounded down (1 dp under 10 days, whole days above); null unless `coverState` is `days`. */
  daysLeft: string | null;
  /** Cost roles only: ₹ per base unit (weighted average). */
  avgCostBase?: string;
  lastCostBase?: string | null;
  /** Cost roles only: on hand × average, to the paisa. */
  value?: string;
  createdAt: string;
  updatedAt: string;
}

export class InventoryListResponseDto {
  items: InventoryItemDto[];
  total: number;
}

export class InventoryItemResponseDto {
  item: InventoryItemDto;
}

export class InventoryMutationResponseDto {
  message: string;
  item: InventoryItemDto;
}

/** UI-4b: one category's stock value (cost roles only). */
export class InventoryCategoryValueDto {
  category: string;
  /** Active items in the category. */
  items: number;
  /** Σ on hand × average cost, in the business currency (decimal string). */
  value: string;
}

export class InventoryStatsDto {
  totalItems: number;
  activeItems: number;
  /** UI-4b: active items whose stock is tracked (the health bar's whole). */
  trackedItems: number;
  /** UI-4b: tracked items above their reorder level (or any stock, with none set). */
  inStockCount: number;
  lowStockCount: number;
  outOfStockCount: number;
  /** Negative on hand, or never counted. */
  countNeededCount: number;
  /** Not counted in the last 14 days (or never). */
  notCountedCount: number;
  expiringCount: number;
  /** UI-4b: tracked items with a reorder level above zero. */
  reorderLevelsSet: number;
  categoryBreakdown: Record<string, number>;
  /** Cost roles only: Σ on hand × average, rounded per row in SQL. */
  stockValue?: string;
  /** UI-4b, cost roles only: stock value per category, largest first. */
  valueByCategory?: InventoryCategoryValueDto[];
}

export class InventoryStatsResponseDto {
  stats: InventoryStatsDto;
}

export class StockMovementRowDto {
  id: string;
  kind: StockMovementKind;
  /** Signed base units (out < 0). Collapsed sale rows carry their sum. */
  qtyBase: string;
  /** On hand after the (last collapsed) row. */
  stockAfterBase: string | null;
  reasonCode: string | null;
  note: string | null;
  sourceType: string | null;
  orderId: string | null;
  orderNumber: string | null;
  /** Sale rows of one order collapse into one ("Order 1042 · 2 lines"). */
  lineCount: number;
  stockOverride: boolean;
  performedBy: string;
  performedAt: string;
  /** Cost roles only. */
  unitCostBase?: string | null;
  value?: string | null;
}

export class StockMovementListResponseDto {
  movements: StockMovementRowDto[];
  total: number;
}

export class StockMovementResultDto {
  message: string;
  item: InventoryItemDto;
  movement: StockMovementRowDto | null;
  /** A retry of an earlier movement with the same idempotency key. */
  idempotentReplay?: boolean;
}

export class UsedInRowDto {
  recipeId: string;
  ownerType: string;
  menuItemId: string | null;
  menuItemName: string | null;
  optionId: string | null;
  optionName: string | null;
  mode: string;
  /** A prep item made from this ingredient (owner `prep_item`). */
  prepItemId: string | null;
  prepItemName: string | null;
  qty: string;
  unit: string;
  qtyBase: string;
}

export class UsedInResponseDto {
  items: UsedInRowDto[];
}

export class CatalogStockStateDto {
  menuItemId: string;
  /** '' for the dish itself. */
  optionId: string;
  state: 'ok' | 'low' | 'out';
  portions: number | null;
}

export class CatalogStockStatesResponseDto {
  states: CatalogStockStateDto[];
}

export class InventoryAvailabilitySettingsDto {
  pos: 'warn' | 'off';
  qr: 'block' | 'warn' | 'off';
  online: 'block' | 'warn' | 'off';
}

export class InventorySettingsResponseDto {
  deductFromSales: boolean;
  availability: InventoryAvailabilitySettingsDto;
  lowPortionThreshold: number;
  foodCostTargetPct: number;
  requireApprovalOutsideTolerance: boolean;
  blindCountsForStaff: boolean;
  receivingToleranceEnforced: boolean;
  receivingTolerancePct: number;
  receivingOverMaxPct: number;
  prepYieldTolerancePct: number;
  varianceTargetPct: number;
  ownerNotifyValue: number;
  /** RX-03: owner approval above this PO total; 0 = off. */
  poApprovalThreshold: number;
  /** RX-04: % a receipt may bill above an owner-approved PO price without an owner's override. */
  receiptCostTolerancePct: number;
  /** RX-05 3-way match: % a bill may bill above the receipt's unbilled quantity. */
  billQtyTolerancePct: number;
  /** RX-05 3-way match: % a bill price may differ from the PO (or GRN) price. */
  billPriceTolerancePct: number;
  /** RX-12: owner posts a count above this gross variance value; 0 = off. */
  countApprovalThreshold: number;
  /** RX-11: transfer invoices at `wac` or `cost_plus_10` (owner-only). */
  transferInvoiceValuation: 'wac' | 'cost_plus_10';
  /** Business overrides only; a group left out uses the §9.2 default. */
  tolerances: ToleranceSettingsResponseDto;
  version: number;
}

export class ToleranceSettingResponseDto {
  pct: number;
  absBase: number;
}

export class ToleranceSettingsResponseDto {
  vegetables?: ToleranceSettingResponseDto;
  fruits?: ToleranceSettingResponseDto;
  meat?: ToleranceSettingResponseDto;
  seafood?: ToleranceSettingResponseDto;
  dairy?: ToleranceSettingResponseDto;
  raw_materials?: ToleranceSettingResponseDto;
  spices?: ToleranceSettingResponseDto;
  condiments?: ToleranceSettingResponseDto;
  beverages?: ToleranceSettingResponseDto;
  prep?: ToleranceSettingResponseDto;
  count_items?: ToleranceSettingResponseDto;
  packaging?: ToleranceSettingResponseDto;
  cleaning?: ToleranceSettingResponseDto;
  equipment?: ToleranceSettingResponseDto;
  retail?: ToleranceSettingResponseDto;
  professional?: ToleranceSettingResponseDto;
  consumables?: ToleranceSettingResponseDto;
  other?: ToleranceSettingResponseDto;
}

// ── Recipes ────────────────────────────────────────────────────────────

export class RecipeLineDto {
  id: string;
  inventoryItemId: string;
  name: string;
  kind: string;
  baseUnit: string;
  displayUnit: string;
  archived: boolean;
  trackStock: boolean;
  qty: string;
  unit: string;
  /** Net per portion, base units. */
  qtyBase: string;
  /** Drawn from stock per portion (net ÷ yield). */
  grossBase: string;
  yieldPct: string;
  yieldPctOverride: string | null;
  /**
   * Cost roles only: the ingredient's weighted average ₹ per base unit, so
   * the editor can cost an unsaved line live (CE-11).
   */
  avgCostBase?: string;
  /** Cost roles only, per portion. */
  lineCost?: string;
}

export class RecipeDto {
  id: string;
  optionId: string | null;
  mode: 'base' | 'scale' | 'add' | 'replace';
  scaleFactor: string | null;
  version: number;
  needsReview: boolean;
  updatedAt: string;
  lines: RecipeLineDto[];
}

export class OptionRecipeDto extends RecipeDto {
  optionName: string;
  /** CAT-9: `variant` = a variant's stock link. */
  slot?: 'size' | 'spiceLevel' | 'addOn' | 'variant';
}

export class OptionCostDto {
  optionId: string;
  mode: string;
  /** What choosing it adds to the food cost (negative for a smaller size). */
  costDelta: string;
}

export class ItemCostingDto {
  price: string;
  foodCost: string;
  foodCostPct: string | null;
  margin: string;
  targetPct: number;
  /** Above the business target. */
  high: boolean;
  source: 'recipe' | 'components' | 'none';
  options: OptionCostDto[];
}

export class ItemCostingResponseDto extends ItemCostingDto {
  menuItemId: string;
}

export class ItemRecipeResponseDto {
  menuItemId: string;
  stopWhenOut: boolean;
  needsReview: boolean;
  base: RecipeDto | null;
  options: OptionRecipeDto[];
  /** Cost roles only. */
  costing?: ItemCostingDto;
}

export class GroupRecipesResponseDto {
  groupId: string;
  options: OptionRecipeDto[];
}

export class CatalogRecipeSummaryRowDto {
  menuItemId: string;
  hasRecipe: boolean;
  needsReview: boolean;
  stopWhenOut: boolean;
  stockState: 'ok' | 'low' | 'out';
  portions: number | null;
  /** Cost roles only. */
  foodCost?: string | null;
  foodCostPct?: string | null;
}

export class CatalogRecipeSummaryResponseDto {
  items: CatalogRecipeSummaryRowDto[];
}

export class InventoryItemListDto {
  items: InventoryItemDto[];
}

export class RecomputeAvailabilityResponseDto {
  /** Dish/option states that changed. */
  changed: number;
}

export class ScanReceiveResponseDto {
  message: string;
  /** Scans posted. */
  received: number;
  /** Barcodes with no active item ("No item found for barcode: …"). */
  errors: string[];
  /** A retry with the same key: nothing new was posted. */
  idempotentReplay?: boolean;
}

export class InventoryMessageResponseDto {
  message: string;
}
