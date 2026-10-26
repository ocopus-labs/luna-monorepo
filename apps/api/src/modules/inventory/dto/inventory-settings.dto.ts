import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  CUSTOMER_AVAILABILITY_MODES,
  POS_AVAILABILITY_MODES,
  TRANSFER_INVOICE_VALUATIONS,
  type CustomerAvailabilityMode,
  type TransferInvoiceValuation,
  type PosAvailabilityMode,
} from '@ocopus/domain';

/** One tolerance band (brief §9.2): % of usage and an absolute floor. */
export class ToleranceSettingDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(50) // TOLERANCE_PCT_MAX
  pct: number;

  /** In the item's base unit (g, ml or pc). */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(100000) // TOLERANCE_ABS_MAX
  absBase: number;
}

/**
 * Bands per group; a group sent replaces that group, a group left out keeps
 * its value. Send null for a group to go back to the §9.2 default.
 */
export class ToleranceSettingsDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  vegetables?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  fruits?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  meat?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  seafood?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  dairy?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  raw_materials?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  spices?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  condiments?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  beverages?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  prep?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  count_items?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  packaging?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  cleaning?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  equipment?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  retail?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  professional?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  consumables?: ToleranceSettingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingDto)
  other?: ToleranceSettingDto | null;
}

export class InventoryAvailabilityDto {
  /** POS: `warn` (confirm to sell) or `off`. */
  @IsOptional()
  @IsIn(POS_AVAILABILITY_MODES)
  pos?: PosAvailabilityMode;

  /** QR table ordering: `block`, `warn` or `off`. */
  @IsOptional()
  @IsIn(CUSTOMER_AVAILABILITY_MODES)
  qr?: CustomerAvailabilityMode;

  /** Online storefront: `block`, `warn` or `off`. */
  @IsOptional()
  @IsIn(CUSTOMER_AVAILABILITY_MODES)
  online?: CustomerAvailabilityMode;
}

/**
 * `PUT …/inventory/settings` (inventory-brief §6.9, D24): partial; fields
 * left out keep their value. Every save is audited.
 */
export class UpdateInventorySettingsDto {
  @IsOptional()
  @IsBoolean()
  deductFromSales?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => InventoryAvailabilityDto)
  availability?: InventoryAvailabilityDto;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  lowPortionThreshold?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  foodCostTargetPct?: number;

  @IsOptional()
  @IsBoolean()
  requireApprovalOutsideTolerance?: boolean;

  @IsOptional()
  @IsBoolean()
  blindCountsForStaff?: boolean;

  @IsOptional()
  @IsBoolean()
  receivingToleranceEnforced?: boolean;

  /** ± % of the ordered quantity that closes a weighed PO line (0–20). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0)
  @Max(20)
  receivingTolerancePct?: number;

  /** Most a PO line may be over-delivered, % (0–100). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0)
  @Max(100)
  receivingOverMaxPct?: number;

  /** ± % of planned yield a prep batch may land without a note (0–50). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0)
  @Max(50)
  prepYieldTolerancePct?: number;

  /** Variance above this % of net sales reads "Above target". */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0.1)
  @Max(100)
  varianceTargetPct?: number;

  /** Owners are told when a posted count's |total variance| reaches this. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  ownerNotifyValue?: number;

  /**
   * RX-03: a purchase order above this total (with GST) waits for an
   * owner's approval when a non-owner sends it. 0 = off.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  poApprovalThreshold?: number;

  /**
   * RX-04: on an owner-approved PO, a receipt may bill each line at most
   * this % above the approved price; above it only an owner can accept it.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  receiptCostTolerancePct?: number;

  /** RX-05 3-way match: % (of the receipt line) a bill may bill above what is unbilled. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(20)
  billQtyTolerancePct?: number;

  /** RX-05 3-way match: % a bill price (or billed charges) may differ either way. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  billPriceTolerancePct?: number;

  /**
   * RX-12: a count whose gross variance value (Σ |line value| at WAC) is
   * above this can be posted only by an owner. 0 = off. Owner-only setting.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  countApprovalThreshold?: number;

  /**
   * RX-11: the value an inter-GSTIN transfer invoice is raised at: `wac`
   * (weighted average cost, default) or `cost_plus_10`. Owner-only setting.
   */
  @IsOptional()
  @IsIn(TRANSFER_INVOICE_VALUATIONS)
  transferInvoiceValuation?: TransferInvoiceValuation;

  @IsOptional()
  @ValidateNested()
  @Type(() => ToleranceSettingsDto)
  tolerances?: ToleranceSettingsDto;

  /** The version loaded; a stale one is 409 SETTINGS_CONFLICT. */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}
