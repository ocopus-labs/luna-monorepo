import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  Max,
  IsArray,
  IsIn,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { TAX_REGIMES } from '@ocopus/domain';
import type { TaxRegime } from '../interfaces';

export class GstConfigDto {
  @IsOptional()
  @IsBoolean()
  compositionScheme?: boolean;

  @IsOptional()
  @IsString()
  placeOfSupply?: string;

  @IsOptional()
  @IsBoolean()
  eInvoiceEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  autoGenerateEinvoice?: boolean;
}

export class VatConfigDto {
  @IsOptional()
  @IsBoolean()
  reverseChargeApplicable?: boolean;

  @IsOptional()
  @IsBoolean()
  ossRegistered?: boolean;
}

export class SalesTaxConfigDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  nexusStates?: string[];

  @IsOptional()
  @IsString()
  taxExemptionId?: string;
}

export class UpdateTaxSettingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsIn(TAX_REGIMES)
  regime?: TaxRegime;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  registrationNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  legalName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  regionCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  regionName?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  defaultTaxRate?: number;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  invoicePrefix?: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(12)
  financialYearStart?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => GstConfigDto)
  gstConfig?: GstConfigDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => VatConfigDto)
  vatConfig?: VatConfigDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => SalesTaxConfigDto)
  salesTaxConfig?: SalesTaxConfigDto;

  /**
   * The section version the form loaded (BE-SET-02); a stale one is 409
   * SETTINGS_CONFLICT. Omit to save unconditionally.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}

export class ValidateRegistrationDto {
  @IsIn(TAX_REGIMES)
  regime: TaxRegime;

  @IsString()
  @MaxLength(50)
  registrationNumber: string;
}
