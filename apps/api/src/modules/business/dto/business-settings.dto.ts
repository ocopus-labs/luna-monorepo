import {
  IsString,
  IsOptional,
  IsObject,
  IsUrl,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
  ArrayMinSize,
  ArrayMaxSize,
  ArrayUnique,
  IsEmail,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  BUSINESS_PALETTES,
  MAX_READY_WINDOW_MINUTES,
  MIN_READY_WINDOW_MINUTES,
  PAYMENT_TENDERS,
  RETENTION,
  STAFF_LANGUAGES,
  POS_DEFAULT_ORDER_TYPES,
  STAFF_RETURN_LIMIT_MAX,
  LABEL_MAKER_ROLES,
  LABEL_SETTINGS_LIMITS,
  type LabelMakerRole,
  type PosDefaultOrderType,
  type BusinessPalette,
  type StaffLanguage,
  type PaymentTender,
} from '@ocopus/domain';
import { IsTimeZone } from 'src/lib/common/decorators/is-time-zone.decorator';
import { IsCurrencyCode } from 'src/lib/common/decorators/is-currency-code.decorator';

/**
 * The section versions a settings form loaded (BE-SET-02). Only the sections
 * this save touches are checked; a stale one is 409 SETTINGS_CONFLICT.
 */
export class ExpectedSettingsVersionsDto {
  @IsOptional() @IsInt() @Min(0) defaults?: number;
  @IsOptional() @IsInt() @Min(0) hours?: number;
  @IsOptional() @IsInt() @Min(0) paymentMethods?: number;
  @IsOptional() @IsInt() @Min(0) serviceCharge?: number;
  @IsOptional() @IsInt() @Min(0) appearance?: number;
  @IsOptional() @IsInt() @Min(0) display?: number;
  @IsOptional() @IsInt() @Min(0) privacy?: number;
  @IsOptional() @IsInt() @Min(0) labels?: number;
}

/**
 * The guest privacy contact and the restaurant's own notice (compliance
 * PR-5). Merged key by key into `settings.privacy`; `null` clears a field.
 * Shown publicly on the guest notice page, so only what the owner chooses
 * to publish goes here.
 */
export class PrivacySettingsDto {
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsEmail()
  @MaxLength(254)
  contactEmail?: string | null;

  /** Digits with an optional leading +, spaces or dashes (7–20 chars). */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Matches(/^\+?[0-9][0-9 -]{5,18}[0-9]$/, {
    message: 'contactPhone must be a phone number',
  })
  contactPhone?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(500)
  noticeUrl?: string | null;

  /**
   * Erase guests with no visit for this many years (compliance PR-3); `null`
   * turns it off (the default). The owner is emailed 48 hours before each
   * erase. Owners only, like the rest of this section.
   */
  @ApiProperty({
    required: false,
    nullable: true,
    type: 'integer',
    enum: [...RETENTION.inactiveGuest.allowedYears],
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @IsIn([...RETENTION.inactiveGuest.allowedYears])
  inactiveGuestEraseYears?: number | null;
}

/**
 * RX-14: the price-tag legal-metrology lines (`settings.labels`, see
 * `@ocopus/domain` `LabelSettings` for the rule each field serves). Merged
 * key by key; `null` clears a text field (the tag then reads the business's
 * own name, address or contact). `sizeChart` is replaced whole.
 */
export class LabelSettingsDto {
  @IsOptional()
  @IsIn(LABEL_MAKER_ROLES)
  @ApiProperty({ enum: LABEL_MAKER_ROLES, required: false })
  makerRole?: LabelMakerRole;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(LABEL_SETTINGS_LIMITS.name)
  makerName?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(LABEL_SETTINGS_LIMITS.address)
  makerAddress?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsEmail()
  @MaxLength(LABEL_SETTINGS_LIMITS.email)
  careEmail?: string | null;

  /** Digits with an optional leading +, spaces or dashes (7–20 chars). */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Matches(/^\+?[0-9][0-9 -]{5,18}[0-9]$/, {
    message: 'carePhone must be a phone number',
  })
  carePhone?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(LABEL_SETTINGS_LIMITS.country)
  countryOfOrigin?: string | null;

  @IsOptional()
  @IsBoolean()
  printMaker?: boolean;

  @IsOptional()
  @IsBoolean()
  packaged?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(LABEL_SETTINGS_LIMITS.netQuantity)
  netQuantity?: string;

  @IsOptional()
  @IsBoolean()
  showPrice?: boolean;

  /**
   * Size value → its measurement in cm/m (`{ "M": "Chest 102 cm" }`), at
   * most 60 entries; keys ≤ 20 and values ≤ 40 characters (400
   * LABEL_SIZE_CHART_INVALID otherwise).
   */
  @IsOptional()
  @IsObject()
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  sizeChart?: Record<string, string>;
}

/**
 * The public order board (public-display-tracking-brief §4.2, BE-PUB-01).
 * Merged key by key into `settings.display`, so a save may send one field.
 */
export class DisplaySettingsDto {
  /** Serve `/display/:slug` to anonymous screens (D1; default off). */
  @IsOptional()
  @IsBoolean()
  publicBoard?: boolean;

  /** Minutes a ready order stays on the public board (D4; default 5). */
  @ApiProperty({
    required: false,
    type: 'integer',
    minimum: MIN_READY_WINDOW_MINUTES,
    maximum: MAX_READY_WINDOW_MINUTES,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_READY_WINDOW_MINUTES)
  @Max(MAX_READY_WINDOW_MINUTES)
  readyWindowMinutes?: number;
}

/** A flat tax rate as a decimal string, 0–100 with at most two decimals. */
export const TAX_RATE_STRING = /^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/;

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

  /** Flat tax rate, percent as a decimal string (`"5"`, `"12.5"`), 0–100. */
  @IsString()
  @IsOptional()
  @Matches(TAX_RATE_STRING, {
    message:
      'taxRate must be a percentage from 0 to 100 with at most two decimals',
  })
  taxRate?: string;

  /**
   * Default staff language (i18n PR 5): the app and server-message language
   * for a member who never chose one. `null` = English (the default).
   */
  @IsOptional()
  @ApiProperty({ enum: STAFF_LANGUAGES, nullable: true, required: false })
  @IsIn(STAFF_LANGUAGES)
  language?: StaffLanguage | null;

  /**
   * QA P1-8: the order type a new sale on the till starts as. `null` = by
   * business type (cafe and food truck: takeaway; others: dine-in). A device
   * still remembers the last type picked on it.
   */
  @IsOptional()
  @ApiProperty({
    enum: POS_DEFAULT_ORDER_TYPES,
    nullable: true,
    required: false,
  })
  @IsIn(POS_DEFAULT_ORDER_TYPES)
  defaultOrderType?: PosDefaultOrderType | null;

  /**
   * RX-19: the most a STAFF member may give back on one bill (earlier returns on it included), in the
   * business currency (two decimals). 0 or `null` = STAFF make no returns
   * (MANAGER+ only). Owners only (403 ROLE_REQUIRED for a manager). The
   * return's value is priced by the server and checked against it under the
   * order lock (403 RETAIL_TILL_STAFF_RETURN_LIMIT).
   */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(STAFF_RETURN_LIMIT_MAX)
  @ApiProperty({ nullable: true, required: false, type: Number })
  staffReturnLimit?: number | null;

  /**
   * Weekly hours keyed `Monday`…`Sunday`; times `HH:mm`; a close at or before
   * the open crosses midnight. Checked in the service (400
   * BUSINESS_HOURS_INVALID) and stored with normalised keys.
   */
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
  @ArrayMaxSize(PAYMENT_TENDERS.length)
  @ArrayUnique()
  @IsOptional()
  paymentMethods?: PaymentTender[];

  /**
   * CQ-22 (V-26): the till asks a member who uses the time clock to clock in
   * before their first sale. Off unless set. Saved with the `defaults`
   * section (Settings › General).
   */
  @IsOptional()
  @IsBoolean()
  clockInBeforeSale?: boolean;

  /**
   * CQ-3 (PD-20): cash taken at the till needs an open cash drawer. Unset =
   * required (the default); `false` = the owner's opt-out (cash may be taken
   * with no drawer open and is then in no drawer's count). Owners only (403
   * ROLE_REQUIRED for a manager). Saved with the `paymentMethods` section.
   */
  @IsOptional()
  @IsBoolean()
  cashDrawerRequired?: boolean;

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

  /** Public order board switch and ready window (MANAGER+, BE-PUB-01). */
  @IsOptional()
  @ValidateNested()
  @Type(() => DisplaySettingsDto)
  display?: DisplaySettingsDto;

  /** Guest privacy contact and notice URL (compliance PR-5). */
  @IsOptional()
  @ValidateNested()
  @Type(() => PrivacySettingsDto)
  privacy?: PrivacySettingsDto;

  /** RX-14: price-tag legal-metrology lines (MANAGER+). */
  @IsOptional()
  @ValidateNested()
  @Type(() => LabelSettingsDto)
  labels?: LabelSettingsDto;

  /** Optimistic concurrency per section this save touches (BE-SET-02). */
  @IsOptional()
  @ValidateNested()
  @Type(() => ExpectedSettingsVersionsDto)
  expectedVersions?: ExpectedSettingsVersionsDto;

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
