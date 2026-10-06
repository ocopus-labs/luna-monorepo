import {
  IsString,
  IsOptional,
  IsObject,
  IsUrl,
  IsArray,
  IsIn,
  IsNumber,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { BUSINESS_PALETTES, type BusinessPalette } from '@ocopus/domain';
import { IsTimeZone } from 'src/lib/common/decorators/is-time-zone.decorator';
import { IsCurrencyCode } from 'src/lib/common/decorators/is-currency-code.decorator';

export class UpdateBusinessSettingsDto {
  @IsString()
  @IsOptional()
  @IsTimeZone()
  timezone?: string;

  /** ISO 4217, upper case (`INR`). */
  @IsString()
  @IsOptional()
  @IsCurrencyCode()
  currency?: string;

  @IsString()
  @IsOptional()
  taxRate?: string;

  @IsObject()
  @IsOptional()
  businessHours?: Record<
    string,
    { open: string; close: string; isClosed?: boolean }
  >;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  paymentMethods?: string[];

  /**
   * Service charge, percent of the discounted subtotal (0–100, two decimals;
   * 0 or null = none). Taxed like the food it is charged on (decision
   * 2026-10-05/06). Applies to staff (POS) orders and quotes; orders already
   * placed keep the rate they were priced with (BE-05).
   */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  serviceCharge?: number | null;

  /**
   * Web app colour palette for this business (owners only; a manager sending
   * it gets 403 ROLE_REQUIRED). Unset reads as `ledger`.
   */
  @IsOptional()
  @IsIn(BUSINESS_PALETTES)
  palette?: BusinessPalette;

  // NOTE: no `features` here on purpose. It used to be declared as
  // `@IsObject() features?: string[]` -- a decorator/type mismatch that
  // rejected the array it claimed to accept, and `updateSettings()` spreads
  // the DTO into the settings JSON, so it would have landed in
  // `settings.features` rather than the `enabledFeatures` column. Feature
  // toggles have dedicated endpoints: POST /business/:id/features/enable|disable.
}

export class UpdateBusinessLogoDto {
  // An empty string is an explicit "remove the logo" -- the only way to clear
  // one. Anything non-empty must be either a `data:` upload or a real URL.
  @IsString()
  @ValidateIf(
    (o: UpdateBusinessLogoDto) => !!o.logo && !o.logo.startsWith('data:'),
  )
  @IsUrl({}, { message: 'logo must be a valid URL' })
  logo: string;
}
