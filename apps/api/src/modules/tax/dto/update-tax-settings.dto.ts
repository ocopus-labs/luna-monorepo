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
  Matches,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { TAX_REGIMES } from '@ocopus/domain';
import type { TaxRegime } from '../interfaces';

/**
 * TAX-3: e-invoice reporting deadline (`gstConfig.einvoice`). The 30-day
 * IRP limit applies at AATO ₹10 crore or more (GSTN advisory 5 Nov 2024,
 * from 1 Apr 2025); `eInvoiceEnabled` stays the on/off switch.
 */
export class EinvoiceConfigDto {
  /** The owner's declared aggregate annual turnover band. */
  @IsOptional()
  @IsIn(['under_5cr', '5cr_to_10cr', '10cr_plus'])
  aatoBand?: 'under_5cr' | '5cr_to_10cr' | '10cr_plus';

  /** Days the IRP accepts a document for (day 1 = its date). Default 30. */
  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(30)
  reportingDeadlineDays?: number;

  /** Alert the owner once an unreported B2B invoice is this many days old. Default 20. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(29)
  warnAfterDays?: number;
}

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

  @IsOptional()
  @ValidateNested()
  @Type(() => EinvoiceConfigDto)
  einvoice?: EinvoiceConfigDto;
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

  /**
   * 1–4 letters or digits, not starting with 0 (the e-invoice schema refuses
   * a leading 0), so every invoice number fits CGST Rule 46(b)'s 16
   * characters (`INV2627/000123`). Omit it to keep the stored prefix (an
   * older, longer one stays as it is; numbers derive a compliant prefix).
   */
  // Literals, not the `@ocopus/domain` constants, so the swagger plugin puts
  // them in the OpenAPI (and the generated zod); `invoice-number.spec.ts`
  // pins them to `INVOICE_PREFIX_PATTERN`.
  @IsOptional()
  @IsString()
  @MaxLength(4)
  @Matches(/^[A-Za-z1-9][A-Za-z0-9]{0,3}$/, {
    message:
      'invoicePrefix must be 1 to 4 letters or numbers, not starting with 0',
  })
  invoicePrefix?: string;

  /**
   * Month (1–12) the financial year starts in. Never chosen: April (4) for an
   * Indian business, January (1) elsewhere.
   */
  @IsOptional()
  @IsInt()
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
