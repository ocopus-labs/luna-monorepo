import { ApiProperty, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  ESTIMATE_EXPIRY_FILTERS,
  ESTIMATE_LINE_CHANGES,
  ESTIMATE_LINE_KINDS,
  ESTIMATE_MANUAL_NAME_MAX,
  ESTIMATE_MANUAL_STATUSES,
  ESTIMATE_MAX_LINES,
  ESTIMATE_MAX_VALIDITY_DAYS,
  ESTIMATE_MIN_VALIDITY_DAYS,
  ESTIMATE_NOTES_MAX,
  ESTIMATE_STATUSES,
  ESTIMATE_WALK_IN_NAME_MAX,
  ORDER_DISCOUNT_TYPES,
  type EstimateExpiryFilter,
  type EstimateLineChange,
  type EstimateLineKind,
  type EstimateManualStatus,
  type EstimateStatus,
} from '@ocopus/domain';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** HSN/SAC: 4–8 digits. */
const HSN = /^\d{4,8}$/;
/** The most one hand-typed unit may cost, in the business currency. */
const MAX_UNIT_PRICE = 10_000_000;

// ── Requests ───────────────────────────────────────────────────────────

/** A discount on one line: a percentage (≤ 100) or an amount off it. */
export class EstimateLineDiscountDto {
  @IsIn(ORDER_DISCOUNT_TYPES)
  type: 'percentage' | 'fixed';

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_UNIT_PRICE)
  value: number;
}

/** The bill discount. STAFF over the cap are refused as at the till. */
export class EstimateDiscountDto {
  @IsIn(ORDER_DISCOUNT_TYPES)
  type: 'percentage' | 'fixed';

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_UNIT_PRICE)
  value: number;
}

/**
 * One line. `catalog`: an item (and its variant) priced by the server from
 * the catalog; any price sent is ignored. `manual`: typed by hand with its
 * own price and GST rate (the server prices it with the cart).
 */
export class EstimateLineInputDto {
  @IsIn(ESTIMATE_LINE_KINDS)
  kind: EstimateLineKind;

  /** `catalog`: the catalog item. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  menuItemId?: string;

  /** `catalog`: the variant, required when the item has variants. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  variantId?: string;

  /** `manual`: what it is. */
  @IsOptional()
  @IsString()
  @MaxLength(ESTIMATE_MANUAL_NAME_MAX)
  name?: string;

  @IsInt()
  @Min(1)
  @Max(999)
  quantity: number;

  /** `manual`: the price of one, as the business prices (with or without tax). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_UNIT_PRICE)
  unitPrice?: number;

  /** `manual`: GST percent (0–100); under a flat rate the business's own rate is used. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  taxRate?: number;

  /** `manual`: HSN/SAC, 4–8 digits. */
  @IsOptional()
  @IsString()
  @Matches(HSN)
  taxCode?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => EstimateLineDiscountDto)
  discount?: EstimateLineDiscountDto;
}

export class CreateEstimateDto {
  /** The per-business customer (id only). Or `walkInName`, never both. */
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(ESTIMATE_WALK_IN_NAME_MAX)
  walkInName?: string;

  /** Business date; default today. */
  @IsOptional()
  @Matches(DATE)
  issuedOn?: string;

  /** Last valid day (business date); default from Settings › Estimates. */
  @IsOptional()
  @Matches(DATE)
  validUntil?: string;

  @IsOptional()
  @IsString()
  @MaxLength(ESTIMATE_NOTES_MAX)
  notes?: string;

  @IsArray()
  @ArrayMaxSize(ESTIMATE_MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => EstimateLineInputDto)
  lines: EstimateLineInputDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => EstimateDiscountDto)
  discount?: EstimateDiscountDto;
}

/** Every field optional; `null` clears the customer, walk-in name, notes or discount. */
export class UpdateEstimateDto extends PartialType(CreateEstimateDto) {}

/** The editor's live pricing: lines and terms, nothing saved. */
export class PriceEstimateDto {
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsArray()
  @ArrayMaxSize(ESTIMATE_MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => EstimateLineInputDto)
  lines: EstimateLineInputDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => EstimateDiscountDto)
  discount?: EstimateDiscountDto;
}

export class EstimateStatusDto {
  @IsIn(ESTIMATE_MANUAL_STATUSES)
  status: EstimateManualStatus;
}

export class ConvertEstimateDto {
  /** The order total the preview showed; a different total now is a 409 `ESTIMATE_REPRICED`. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  expectedTotal: number;

  /** Leave the hand-typed lines off the order (else 409 `ESTIMATE_MANUAL_LINES`). */
  @IsOptional()
  @IsBoolean()
  dropManualLines?: boolean;

  /** Sell lines the stock says are out (after the 409 `ITEM_OUT_OF_STOCK`). */
  @IsOptional()
  @IsBoolean()
  stockOverride?: boolean;
}

export class EstimateListQueryDto {
  @IsOptional()
  @IsIn(ESTIMATE_STATUSES)
  status?: EstimateStatus;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  /** The order an estimate became (the order page's link back). */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  orderId?: string;

  @IsOptional()
  @IsIn(ESTIMATE_EXPIRY_FILTERS)
  expiry?: EstimateExpiryFilter;

  /** The number, or part of it. */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  offset?: number;
}

export class UpdateEstimateSettingsDto {
  @IsOptional()
  @IsInt()
  @Min(ESTIMATE_MIN_VALIDITY_DAYS)
  @Max(ESTIMATE_MAX_VALIDITY_DAYS)
  validityDays?: number;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z1-9][A-Za-z0-9]{0,3}$/)
  prefix?: string;

  @IsOptional()
  @IsBoolean()
  staffCanCreate?: boolean;
}

// ── Responses ──────────────────────────────────────────────────────────

/** One line as the server priced it. Amounts are strings to the paisa. */
export class EstimateLineDto {
  lineIndex: number;
  @ApiProperty({ enum: ESTIMATE_LINE_KINDS })
  kind: EstimateLineKind;
  menuItemId: string | null;
  variantId: string | null;
  name: string;
  quantity: number;
  /** One unit, before discounts. */
  unitPrice: string;
  /** quantity × unit price. */
  amount: string;
  /** What the line's own discount and any scheme take off. */
  discountAmount: string;
  promotionName: string | null;
  /** The GST rate charged (rate rules applied). */
  taxRate: number;
  taxCode: string | null;
  discount: EstimateLineDiscountDto | null;
}

export class EstimateTaxRateDto {
  rate: number;
  taxableValue: string;
  tax: string;
}

export class EstimateTotalsDto {
  /** Σ line amounts before any discount. */
  gross: string;
  /** Line discounts and schemes. */
  lineDiscounts: string;
  /** The bill discount. */
  billDiscount: string;
  /** After every discount (the engine's subtotal less the bill discount). */
  net: string;
  tax: string;
  total: string;
  /** Prices include the tax (the tax is inside the total, shown for information). */
  pricesIncludeTax: boolean;
  /** No tax regime: no GST lines. */
  taxRegime: string | null;
  /** CGST/SGST/IGST/… totals. */
  taxHeads: Record<string, string>;
  @ApiProperty({ type: [EstimateTaxRateDto] })
  taxRates: EstimateTaxRateDto[];
}

export class EstimatePriceResponseDto {
  currency: string;
  @ApiProperty({ type: [EstimateLineDto] })
  lines: EstimateLineDto[];
  @ApiProperty({ type: EstimateTotalsDto })
  totals: EstimateTotalsDto;
}

export class EstimatePartyDto {
  customerId: string | null;
  /** The customer's or the walk-in's name. */
  name: string | null;
  /** The customer's phone, last four digits only. */
  phoneLast4: string | null;
  walkIn: boolean;
}

export class EstimateOrderLinkDto {
  id: string;
  orderNumber: string;
  status: string;
}

export class EstimateSummaryDto {
  id: string;
  number: string;
  @ApiProperty({ enum: ESTIMATE_STATUSES })
  status: EstimateStatus;
  issuedOn: string;
  validUntil: string;
  /** Days to the validity date from today (negative once past). */
  daysLeft: number;
  @ApiProperty({ type: EstimatePartyDto })
  party: EstimatePartyDto;
  currency: string;
  /** Null when the caller may not see money totals beyond their own (STAFF on another's: never listed). */
  total: string | null;
  lineCount: number;
  createdBy: string;
  createdAt: string;
  convertedOrderId: string | null;
}

/** What the caller may do (worked out by the server for this caller). */
export class EstimateAbilitiesDto {
  create: boolean;
  convert: boolean;
  delete: boolean;
  settings: boolean;
  /** Totals across estimates (the funnel's value). STAFF never. */
  seeTotals: boolean;
}

export class EstimateFunnelDto {
  /** Every estimate made (the funnel's first step). */
  made: number;
  /** Ever sent to the customer (sent, then accepted, declined or converted). */
  everSent: number;
  /** Ever accepted (accepted or converted). */
  everAccepted: number;
  open: number;
  sent: number;
  accepted: number;
  converted: number;
  declined: number;
  expired: number;
  /** Converted value this list window (MANAGER+ and ACCOUNTANT only). */
  convertedValue: string | null;
  openValue: string | null;
}

export class EstimateListResponseDto {
  @ApiProperty({ type: [EstimateSummaryDto] })
  estimates: EstimateSummaryDto[];
  total: number;
  today: string;
  currency: string;
  @ApiProperty({ type: EstimateFunnelDto })
  funnel: EstimateFunnelDto;
  @ApiProperty({ type: EstimateAbilitiesDto })
  can: EstimateAbilitiesDto;
}

export class EstimateDetailDto extends EstimateSummaryDto {
  financialYear: string;
  notes: string | null;
  @ApiProperty({ type: [EstimateLineDto] })
  lines: EstimateLineDto[];
  @ApiProperty({ type: EstimateTotalsDto })
  totals: EstimateTotalsDto;
  @ApiProperty({ type: EstimateDiscountDto, nullable: true })
  discount: EstimateDiscountDto | null;
  sentAt: string | null;
  acceptedAt: string | null;
  declinedAt: string | null;
  convertedAt: string | null;
  @ApiProperty({ type: EstimateOrderLinkDto, nullable: true })
  order: EstimateOrderLinkDto | null;
  /** A live public link exists until then (the URL itself is shown only when shared). */
  shareExpiresAt: string | null;
  @ApiProperty({ type: EstimateAbilitiesDto })
  can: EstimateAbilitiesDto;
  /** Editable in its status (draft or sent). */
  editable: boolean;
}

export class EstimateResponseDto {
  @ApiProperty({ type: EstimateDetailDto })
  estimate: EstimateDetailDto;
}

export class EstimateDeleteResponseDto {
  deleted: boolean;
}

export class EstimateShareResponseDto {
  /** `/e/<token>` on the guest host. Shown once; a new share replaces it. */
  url: string;
  expiresAt: string;
  /** A message for WhatsApp / SMS / copy (no contact details). */
  text: string;
  @ApiProperty({ type: EstimateDetailDto })
  estimate: EstimateDetailDto;
}

export class EstimateConvertLineDto {
  lineIndex: number;
  name: string;
  quantity: number;
  @ApiProperty({ enum: ESTIMATE_LINE_CHANGES })
  change: EstimateLineChange;
  /** On the estimate. */
  before: string;
  /** Today; null when it won't be on the order. */
  now: string | null;
  beforeUnit: string;
  nowUnit: string | null;
}

export class EstimateConvertPreviewDto {
  currency: string;
  @ApiProperty({ type: [EstimateConvertLineDto] })
  lines: EstimateConvertLineDto[];
  /** The estimate's total. */
  estimateTotal: string;
  /** What the order will total today (send as `expectedTotal`). */
  orderTotal: string;
  @ApiProperty({ type: EstimateTotalsDto })
  totals: EstimateTotalsDto;
  manualLines: number;
  unavailableLines: number;
  /** Any line priced differently from the estimate. */
  changed: boolean;
  expired: boolean;
}

export class EstimateConvertResponseDto {
  orderId: string;
  orderNumber: string;
  @ApiProperty({ type: EstimateDetailDto })
  estimate: EstimateDetailDto;
}

export class EstimateSettingsResponseDto {
  validityDays: number;
  prefix: string;
  staffCanCreate: boolean;
  /** The next number as it would print now (not reserved). */
  nextNumber: string;
}

// ── Public view (`/e/<token>`) ─────────────────────────────────────────

export class PublicEstimateBusinessDto {
  name: string;
  logo: string | null;
  addressLines: string[];
  gstin: string | null;
}

export class PublicEstimateLineDto {
  name: string;
  quantity: number;
  unitPrice: string;
  amount: string;
  discountAmount: string;
  taxRate: number;
  taxCode: string | null;
}

export class PublicEstimateDto {
  @ApiProperty({ type: PublicEstimateBusinessDto })
  business: PublicEstimateBusinessDto;
  number: string;
  @ApiProperty({ enum: ESTIMATE_STATUSES })
  status: EstimateStatus;
  issuedOn: string;
  validUntil: string;
  /** The customer's or walk-in's name; never contact details. */
  customerName: string | null;
  currency: string;
  @ApiProperty({ type: [PublicEstimateLineDto] })
  lines: PublicEstimateLineDto[];
  @ApiProperty({ type: EstimateTotalsDto })
  totals: EstimateTotalsDto;
  notes: string | null;
}
