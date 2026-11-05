import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsEmail,
  IsObject,
  ValidateNested,
  ValidateIf,
  MinLength,
  MaxLength,
  IsUrl,
  IsNumber,
  IsArray,
  IsIn,
  Max,
  Min,
  Matches,
  ArrayMinSize,
  ArrayUnique,
} from 'class-validator';
import {
  BUSINESS_KINDS,
  BUSINESS_PALETTES,
  LOCATION_ACCURACY_MAX_M,
  STORED_LOCATION_SOURCES,
  PAYMENT_TENDERS,
  type StoredLocationSource,
  type BusinessKind,
  type BusinessPalette,
} from '@ocopus/domain';
import { TAX_RATE_STRING } from './business-settings.dto';
import { Type } from 'class-transformer';
import { IsTimeZone } from 'src/lib/common/decorators/is-time-zone.decorator';
import { IsCurrencyCode } from 'src/lib/common/decorators/is-currency-code.decorator';
import { BUSINESS_TYPES, BusinessType } from '../config/business-types.config';

export class AddressDto {
  @IsString()
  @IsOptional()
  @MaxLength(255)
  street?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  city?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  state?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  country: string;

  @IsString()
  @IsOptional()
  @MaxLength(20)
  postalCode?: string;

  /** Latitude in degrees, −90 to 90 (CH-3b: 0 is a real coordinate). */
  @IsNumber()
  @IsOptional()
  @Min(-90)
  @Max(90)
  lat?: number;

  /** Longitude in degrees, −180 to 180. */
  @IsNumber()
  @IsOptional()
  @Min(-180)
  @Max(180)
  lng?: number;

  /**
   * MAP-3: how the pin was set: search | gps | pin | typed from the
   * location field, or `geocoded` echoed back unchanged for a pin the
   * re-geocode script set. Stored only with a pin; without one (or without
   * this field) the stored source is null ("unknown"). Metadata only, never
   * trusted for anything. No Mapbox place id is accepted or stored.
   */
  @IsOptional()
  @IsIn(STORED_LOCATION_SOURCES)
  source?: StoredLocationSource;

  /** MAP-3: a GPS fix's accuracy in metres; kept only when `source` is `gps`. */
  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(LOCATION_ACCURACY_MAX_M)
  accuracyM?: number;
}

export class ContactDto {
  @IsEmail()
  @IsOptional()
  @MaxLength(255)
  email?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  phone?: string;

  @IsUrl()
  @IsOptional()
  @MaxLength(500)
  website?: string;
}

export class CreateBusinessSettingsDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @IsTimeZone()
  timezone: string;

  /** ISO 4217, upper case (`INR`). */
  @IsString()
  @IsNotEmpty()
  @IsCurrencyCode()
  currency: string;

  /** Flat tax rate, percent as a decimal string, 0–100 with at most two decimals. */
  @IsString()
  @IsOptional()
  @MaxLength(10)
  @Matches(TAX_RATE_STRING, {
    message:
      'taxRate must be a percentage from 0 to 100 with at most two decimals',
  })
  taxRate?: string;

  // `whitelist: true` strips anything not declared here. These two were sent by
  // the settings form for a long time and silently dropped at this boundary.
  @IsObject()
  @IsOptional()
  businessHours?: Record<
    string,
    { open: string; close: string; isClosed?: boolean }
  >;

  /** POS tenders from the one vocabulary (`cash`, `card`, `upi`, `digital`); at least one. */
  @IsArray()
  @IsIn(PAYMENT_TENDERS, { each: true })
  @ArrayMinSize(1)
  @ArrayUnique()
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
   * it gets 403 ROLE_REQUIRED). Unset reads as `luna`.
   */
  @IsOptional()
  @IsIn(BUSINESS_PALETTES)
  palette?: BusinessPalette;
}

export class CreateBusinessDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @IsIn(Object.values(BUSINESS_TYPES))
  type: BusinessType;

  /**
   * RX-08: `store` (default) or `warehouse`. A warehouse holds and moves
   * stock but has no POS, guest pages, QR or tables; it is created only from
   * a franchise (`POST /franchises/:id/businesses/create`), else
   * 400 `WAREHOUSE_NEEDS_FRANCHISE`. Never changed after creation.
   */
  @IsOptional()
  @IsIn(BUSINESS_KINDS)
  businessKind?: BusinessKind;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @ValidateIf((o) => o.logo && !o.logo.startsWith('data:'))
  @IsUrl({}, { message: 'logo must be a valid URL' })
  logo?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  subType?: string;

  @IsObject()
  @ValidateNested()
  @Type(() => AddressDto)
  address: AddressDto;

  @IsObject()
  @ValidateNested()
  @Type(() => ContactDto)
  contact: ContactDto;

  @IsObject()
  @ValidateNested()
  @Type(() => CreateBusinessSettingsDto)
  settings: CreateBusinessSettingsDto;
}
