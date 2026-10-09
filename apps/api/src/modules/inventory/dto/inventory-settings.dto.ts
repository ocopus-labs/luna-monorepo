import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  CUSTOMER_AVAILABILITY_MODES,
  POS_AVAILABILITY_MODES,
  type CustomerAvailabilityMode,
  type PosAvailabilityMode,
} from '@ocopus/domain';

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

  /** The version loaded; a stale one is 409 SETTINGS_CONFLICT. */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}
