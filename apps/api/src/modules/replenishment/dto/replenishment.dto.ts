import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import {
  REPLENISH_COVER_MAX,
  REPLENISH_COVER_MIN,
  REPLENISH_DRAFT_MAX_LINES,
  REPLENISH_LEAD_TIME_MAX,
  REPLENISH_MODES,
  REPLENISH_PROBLEMS,
  REPLENISH_RULES_BULK_MAX,
  REPLENISH_SOURCES,
  REPLENISH_VELOCITY_WINDOWS,
  type ReplenishMode,
  type ReplenishSource,
} from '@ocopus/domain';

// ── Requests ──────────────────────────────────────────────────────────

/**
 * `PUT …/replenishment/rules`: the same settings on one or more stock items
 * of this outlet (an upsert per item). Quantities in each item's display
 * unit. Velocity mode reads `reorderPoint` as safety stock and ignores
 * `maxLevel`.
 */
export class UpsertReplenishmentRulesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(REPLENISH_RULES_BULK_MAX)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  inventoryItemIds: string[];

  @IsIn(REPLENISH_MODES)
  mode: ReplenishMode;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  @Type(() => Number)
  reorderPoint: number;

  /** Fixed without a max: what to order. Otherwise the minimum order. */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  @Type(() => Number)
  reorderQuantity: number;

  /** Fixed mode: order up to this level (≥ the reorder point). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  @Type(() => Number)
  maxLevel?: number | null;

  @IsIn(REPLENISH_SOURCES)
  source: ReplenishSource;

  /** `supplier` source: an active supplier of this outlet, or none. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  supplierId?: string | null;

  /** `warehouse` source: a warehouse this outlet takes stock from by challan. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  sourceBusinessId?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsIn(REPLENISH_VELOCITY_WINDOWS)
  velocityDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(REPLENISH_LEAD_TIME_MAX)
  leadTimeDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(REPLENISH_COVER_MIN)
  @Max(REPLENISH_COVER_MAX)
  coverDays?: number;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class ReplenishmentSuggestionsQueryDto {
  /** `true` = every rule, including items that need nothing now. */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  all?: boolean;
}

export class ReplenishmentDraftLineDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  inventoryItemId: string;

  /** In the item's display unit, as the manager confirmed it. */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1_000_000)
  @Type(() => Number)
  qty: number;
}

/**
 * `POST …/replenishment/drafts`: the confirmed lines become a transfer
 * request per warehouse and a draft PO per supplier. Nothing is sent: the
 * warehouse approves its request, a manager sends each PO.
 */
export class CreateReplenishmentDraftsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(REPLENISH_DRAFT_MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => ReplenishmentDraftLineDto)
  lines: ReplenishmentDraftLineDto[];

  /**
   * One key per confirmation: each draft it makes is keyed from it, so a
   * retry of the same body returns the same drafts and makes no second one.
   */
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/)
  idempotencyKey: string;
}

export class HqReplenishmentQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  businessId?: string;
}

// ── Responses ─────────────────────────────────────────────────────────

export class ReplenishmentPartyDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
}

export class ReplenishmentWarehouseDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  /** The warehouse's on hand in this item's display unit; null when unknown. */
  @ApiProperty({ nullable: true, type: String }) onHand: string | null;
}

export class ReplenishmentRuleDto {
  @ApiProperty() id: string;
  @ApiProperty() inventoryItemId: string;
  @ApiProperty() itemName: string;
  @ApiProperty() sku: string;
  @ApiProperty() itemActive: boolean;
  @ApiProperty() displayUnit: string;
  @ApiProperty({ enum: REPLENISH_MODES }) mode: string;
  @ApiProperty({ description: 'Display unit, 3 dp' }) reorderPoint: string;
  @ApiProperty() reorderQuantity: string;
  @ApiProperty({ nullable: true, type: String }) maxLevel: string | null;
  @ApiProperty({ enum: REPLENISH_SOURCES }) source: string;
  @ApiProperty({ nullable: true, type: ReplenishmentPartyDto })
  supplier: ReplenishmentPartyDto | null;
  @ApiProperty({ nullable: true, type: ReplenishmentPartyDto })
  warehouse: ReplenishmentPartyDto | null;
  @ApiProperty({ nullable: true, type: Number }) velocityDays: number | null;
  @ApiProperty({ nullable: true, type: Number }) leadTimeDays: number | null;
  @ApiProperty({ nullable: true, type: Number }) coverDays: number | null;
  @ApiProperty() enabled: boolean;
}

export class ReplenishmentRulesResponseDto {
  @ApiProperty({ type: [ReplenishmentRuleDto] }) rules: ReplenishmentRuleDto[];
}

export class ReplenishmentSuggestionDto {
  @ApiProperty() inventoryItemId: string;
  @ApiProperty() name: string;
  @ApiProperty() sku: string;
  @ApiProperty() displayUnit: string;
  @ApiProperty({ enum: REPLENISH_MODES }) mode: string;
  /** Display unit, 3 dp. */
  @ApiProperty() onHand: string;
  /** Open purchase order lines. */
  @ApiProperty() onOrder: string;
  /** Transfers coming in (requested, approved, in transit). */
  @ApiProperty() inbound: string;
  /** Promised to other branches (requested / approved transfers out). */
  @ApiProperty() committed: string;
  @ApiProperty() position: string;
  /** Demand a day over `velocityDays` complete days. */
  @ApiProperty() dailyDemand: string;
  @ApiProperty() velocityDays: number;
  @ApiProperty() min: string;
  @ApiProperty({ nullable: true, type: String }) max: string | null;
  /** What to order, rounded up; "0" when nothing is needed. */
  @ApiProperty() suggestedQty: string;
  @ApiProperty({ enum: REPLENISH_SOURCES }) source: string;
  @ApiProperty({ nullable: true, type: ReplenishmentPartyDto })
  supplier: ReplenishmentPartyDto | null;
  @ApiProperty({ nullable: true, type: ReplenishmentWarehouseDto })
  warehouse: ReplenishmentWarehouseDto | null;
  @ApiProperty({ nullable: true, enum: REPLENISH_PROBLEMS, type: String })
  problem: string | null;
}

export class ReplenishmentSuggestionsDto {
  @ApiProperty() asOf: string;
  @ApiProperty() timeZone: string;
  /** Local date of the last complete day the demand counts. */
  @ApiProperty() demandThrough: string;
  @ApiProperty() ruleCount: number;
  /** More rules than one read takes (`REPLENISH_RULES_READ_MAX`). */
  @ApiProperty() truncated: boolean;
  /** Whether warehouse sources can be used here (`stock-transfers` on). */
  @ApiProperty() transfersEnabled: boolean;
  @ApiProperty({ type: [ReplenishmentSuggestionDto] })
  lines: ReplenishmentSuggestionDto[];
}

export class ReplenishmentSuggestionsResponseDto {
  @ApiProperty({ type: ReplenishmentSuggestionsDto })
  suggestions: ReplenishmentSuggestionsDto;
}

export class ReplenishmentSourcesResponseDto {
  /** Warehouses this outlet takes stock from by challan (empty without transfers). */
  @ApiProperty({ type: [ReplenishmentPartyDto] })
  warehouses: ReplenishmentPartyDto[];
  @ApiProperty() transfersEnabled: boolean;
}

export class ReplenishmentDraftTransferDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: ReplenishmentPartyDto }) from: ReplenishmentPartyDto;
  @ApiProperty() lineCount: number;
  @ApiProperty() replay: boolean;
}

export class ReplenishmentDraftPoDto {
  @ApiProperty() id: string;
  @ApiProperty() orderNumber: string;
  @ApiProperty({ nullable: true, type: ReplenishmentPartyDto })
  supplier: ReplenishmentPartyDto | null;
  @ApiProperty() lineCount: number;
  @ApiProperty() replay: boolean;
}

export class ReplenishmentDraftSkippedDto {
  @ApiProperty() inventoryItemId: string;
  @ApiProperty({ enum: REPLENISH_PROBLEMS }) reason: string;
}

export class ReplenishmentDraftFailedDto {
  @ApiProperty({ enum: REPLENISH_SOURCES }) source: string;
  /** The warehouse or supplier id; null for a PO without a supplier. */
  @ApiProperty({ nullable: true, type: String }) sourceId: string | null;
  @ApiProperty() code: string;
  @ApiProperty() message: string;
  @ApiProperty() lineCount: number;
}

export class ReplenishmentDraftsResponseDto {
  @ApiProperty({ type: [ReplenishmentDraftTransferDto] })
  transfers: ReplenishmentDraftTransferDto[];
  @ApiProperty({ type: [ReplenishmentDraftPoDto] })
  purchaseOrders: ReplenishmentDraftPoDto[];
  @ApiProperty({ type: [ReplenishmentDraftSkippedDto] })
  skipped: ReplenishmentDraftSkippedDto[];
  @ApiProperty({ type: [ReplenishmentDraftFailedDto] })
  failed: ReplenishmentDraftFailedDto[];
}

// ── HQ ────────────────────────────────────────────────────────────────

export class HqReplenishmentOutletDto {
  @ApiProperty() businessId: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['store', 'warehouse'] }) kind: string;
  /** `off`: the outlet doesn't have inventory automation, so it has no suggestions. */
  @ApiProperty({ enum: ['ok', 'off'] }) state: string;
  @ApiProperty() needCount: number;
  @ApiProperty() fromWarehouse: number;
  @ApiProperty() fromSupplier: number;
  @ApiProperty() problemCount: number;
  @ApiProperty() truncated: boolean;
  /** The first `REPLENISH_HQ_LINES_MAX` lines that need stock (quantities only). */
  @ApiProperty({ type: [ReplenishmentSuggestionDto] })
  lines: ReplenishmentSuggestionDto[];
}

export class HqReplenishmentNotCoveredDto {
  @ApiProperty() businessId: string;
  @ApiProperty() name: string;
}

export class HqReplenishmentDto {
  @ApiProperty() asOf: string;
  @ApiProperty({ type: [HqReplenishmentOutletDto] })
  outlets: HqReplenishmentOutletDto[];
  /** Outlets not on Enterprise (or in grace): listed, never read. */
  @ApiProperty({ type: [HqReplenishmentNotCoveredDto] })
  notCovered: HqReplenishmentNotCoveredDto[];
}

export class HqReplenishmentResponseDto {
  @ApiProperty({ type: HqReplenishmentDto }) replenishment: HqReplenishmentDto;
}

// ── RX-43 HQ stock health ─────────────────────────────────────────────

export class HqStockHealthLineDto {
  @ApiProperty() inventoryItemId: string;
  @ApiProperty() name: string;
  @ApiProperty() sku: string;
  @ApiProperty() displayUnit: string;
  /** Display unit, 3 dp. */
  @ApiProperty() onHand: string;
  @ApiProperty() min: string;
  @ApiProperty({ nullable: true, type: String }) max: string | null;
  /** `low`: on hand at or below the rule's min; `over`: above its max. */
  @ApiProperty({ enum: ['low', 'over'] }) state: 'low' | 'over';
}

export class HqStockHealthOutletDto {
  @ApiProperty() businessId: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['store', 'warehouse'] }) kind: string;
  /** Active stock items it tracks. */
  @ApiProperty() items: number;
  /** Of those, at or below zero. */
  @ApiProperty() outOfStock: number;
  /** Items with an enabled reorder rule (RX-47). */
  @ApiProperty() rules: number;
  /**
   * CQ-25: items with a reorder level of any kind: an enabled rule, or a
   * par level on the item (what the outlet's own stock list judges by).
   */
  @ApiProperty() levels: number;
  /** On hand at or below the rule's min (fixed, or from demand) or the item's par. */
  @ApiProperty() low: number;
  /** On hand above the rule's max. */
  @ApiProperty() over: number;
  /** Transfers dispatched to it (after it joined) and not all received. */
  @ApiProperty() inboundTransfers: number;
  /** More rules than one read takes, or more lines than listed. */
  @ApiProperty() truncated: boolean;
  /** Low items first, then over; at most `REPLENISH_HQ_LINES_MAX`. Quantities only. */
  @ApiProperty({ type: [HqStockHealthLineDto] }) lines: HqStockHealthLineDto[];
}

export class HqStockHealthDto {
  @ApiProperty() asOf: string;
  @ApiProperty({ type: [HqStockHealthOutletDto] })
  outlets: HqStockHealthOutletDto[];
  /** Outlets not on Enterprise (or in grace): listed, never read. */
  @ApiProperty({ type: [HqReplenishmentNotCoveredDto] })
  notCovered: HqReplenishmentNotCoveredDto[];
}

export class HqStockHealthResponseDto {
  @ApiProperty({ type: HqStockHealthDto }) stockHealth: HqStockHealthDto;
}
