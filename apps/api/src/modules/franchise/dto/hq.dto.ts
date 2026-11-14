import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  FranchiseAnalyticsQueryDto,
  FranchiseCompareQueryDto,
} from './franchise-query.dto';
import {
  FranchiseAnalyticsDto,
  FranchiseCompareDto,
  FranchiseCoverageSummaryDto,
  FranchiseUncoveredOutletDto,
} from './franchise-response.dto';

/**
 * RX-37 (franchise-plan F5): the HQ reporting API. Every read goes through
 * `hqScope` (the caller's outlets, clipped at each outlet's join, covered or
 * in grace only), reads each outlet on its own clock and in its own
 * currency, and never sums across currencies. Money fields are null (and
 * `money` false) for a role without revenue visibility.
 */

const BOOL = ({ value }: { value: unknown }) =>
  value === true || value === 'true' || value === '1'
    ? true
    : value === false || value === 'false' || value === '0'
      ? false
      : value;

// ── Queries ──────────────────────────────────────────────────────────────

export class HqCompareQueryDto extends FranchiseCompareQueryDto {}

export class HqSalesQueryDto extends FranchiseAnalyticsQueryDto {}

/** RX-22: the offers report's range (`period`, or `from`/`to`). */
export class HqOffersQueryDto extends FranchiseAnalyticsQueryDto {}

export class HqTrendQueryDto extends FranchiseAnalyticsQueryDto {
  /** `day` (default up to 92 days) or `week` (seven-day runs from `from`). */
  @IsOptional()
  @IsIn(['day', 'week'], { message: 'grain must be day or week' })
  grain?: 'day' | 'week';

  /** One outlet in the caller's scope; any other id reads nothing. */
  @IsOptional()
  @IsUUID()
  businessId?: string;
}

export class HqTopItemsQueryDto extends FranchiseAnalyticsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  /** Rank by quantity (default) or by value (value needs revenue visibility). */
  @IsOptional()
  @IsIn(['quantity', 'value'], { message: 'orderBy must be quantity or value' })
  orderBy?: 'quantity' | 'value';

  /**
   * A style's key from the list (`menuItemId`, or `name:<name>`): its sales
   * by variant (size / colour) instead. Read from the invoices themselves,
   * so the range is at most 92 days (400 `HQ_RANGE_TOO_LONG`).
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Matches(/^(name:[\s\S]*|\S+)$/, { message: 'style is not valid' })
  style?: string;

  /** One outlet in the caller's scope; any other id reads nothing. */
  @IsOptional()
  @IsUUID()
  businessId?: string;
}

export class HqStockQueryDto {
  /**
   * `style` (default): the brand catalog's items (styles), each with its
   * stock at every outlet through the outlet's stock links. `sku`: every
   * stock item, matched across outlets by SKU (local items included).
   */
  @IsOptional()
  @IsIn(['style', 'sku'], { message: 'by must be style or sku' })
  by?: 'style' | 'sku';

  /** `by=style`: also break each style down by variant. */
  @IsOptional()
  @Transform(BOOL)
  @IsBoolean()
  variants?: boolean;

  /** The last row's `key` from the previous page (`nextCursor`). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  after?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  /** Name, SKU or style code contains (case-insensitive). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** One outlet in the caller's scope; any other id reads nothing. */
  @IsOptional()
  @IsUUID()
  businessId?: string;
}

// ── Responses ────────────────────────────────────────────────────────────

export class HqTodayResponseDto {
  /** Today on each outlet's clock vs the same weekday last week, up to now's time of day. */
  today: FranchiseCompareDto;
}

export class HqSalesResponseDto {
  sales: FranchiseAnalyticsDto;
}

export class HqCompareResponseDto {
  comparison: FranchiseCompareDto;
}

export class HqTrendBucketDto {
  /** `YYYY-MM-DD` keys, inclusive (a week may be cut short). */
  from: string;
  to: string;
  netSales: number;
  grossSales: number;
  refunds: number;
  bills: number;
}

export class HqTrendCurrencyDto {
  currency: string;
  /** Outlets that bill in this currency. */
  outlets: number;
  buckets: HqTrendBucketDto[];
}

export class HqTrendDto {
  asOf: string;
  money: boolean;
  grain: 'day' | 'week';
  /** One series per currency; empty without revenue visibility. */
  currencies: HqTrendCurrencyDto[];
  coverage: FranchiseCoverageSummaryDto;
  notCovered: FranchiseUncoveredOutletDto[];
}

export class HqTrendResponseDto {
  trend: HqTrendDto;
}

export class HqTopItemDto {
  /** `menuItemId` (the style), or `name:<name>` for a line without one; with `style`, the variant id ('' for none). */
  key: string;
  /** The latest name (or variant label) it was sold under. */
  name: string;
  menuItemId: string | null;
  /** Variant rows only: the variant's SKU at the time of sale. */
  sku: string | null;
  quantity: number;
  /** Σ line value before order discounts, excl. tax; null without revenue visibility. */
  value: number | null;
  /** Outlets that sold it in the range. */
  outlets: number;
}

export class HqTopItemsCurrencyDto {
  currency: string;
  items: HqTopItemDto[];
  /** Over every item (or variant), not only the listed ones. */
  totalQuantity: number;
  totalValue: number | null;
  count: number;
}

export class HqTopItemsDto {
  asOf: string;
  money: boolean;
  /** `style`: the brand's styles; `variant`: one style by variant. */
  level: 'style' | 'variant';
  style: string | null;
  currencies: HqTopItemsCurrencyDto[];
  coverage: FranchiseCoverageSummaryDto;
  notCovered: FranchiseUncoveredOutletDto[];
}

export class HqTopItemsResponseDto {
  topItems: HqTopItemsDto;
}

export class HqStockOutletDto {
  businessId: string;
  name: string;
  currency: string;
  kind: string;
  coverage: 'covered' | 'grace';
  graceUntil: string | null;
}

/** One outlet's stock of a row: on hand now and on its way in. */
export class HqStockCellDto {
  businessId: string;
  /** Base units (pc/g/ml), 3 dp; negative when the outlet needs a count. */
  onHand: string;
  /** Dispatched to this outlet, not yet received or written off. */
  inTransit: string;
  /** On hand at weighted average cost (negative stock counts as 0); null without revenue visibility. */
  value: string | null;
  /** In transit at the dispatched cost; null without revenue visibility. */
  inTransitValue: string | null;
}

export class HqStockMoneyDto {
  currency: string;
  value: string;
  inTransitValue: string;
}

export class HqStockVariantDto {
  variantId: string;
  /** "M / Navy". */
  label: string;
  sku: string | null;
  cells: HqStockCellDto[];
}

export class HqStockRowDto {
  /** The SKU (`by=sku`) or the brand item id (`by=style`): the paging cursor. */
  key: string;
  name: string;
  sku: string | null;
  styleCode: string | null;
  /** The stock items' base unit, or null when outlets differ. */
  baseUnit: string | null;
  /**
   * CQ-25: the unit to show quantities in (the outlets' display unit, e.g.
   * kg over g), or null when they differ (show the base unit). Quantities
   * stay base units.
   */
  displayUnit: string | null;
  /** Σ over the outlets (null when units differ). */
  onHand: string | null;
  inTransit: string | null;
  /** Per currency; empty without revenue visibility. */
  totals: HqStockMoneyDto[];
  /** Outlets with a stock item or stock on the way; others have none. */
  cells: HqStockCellDto[];
  /** `by=style&variants=true`: per variant. */
  variants?: HqStockVariantDto[];
}

/** Whole-outlet stock (every active item), first page only. */
export class HqStockOutletTotalDto {
  businessId: string;
  currency: string;
  items: number;
  /** Equals the outlet's own inventory stock value; null without revenue visibility. */
  value: string | null;
  inTransitValue: string | null;
}

export class HqStockDto {
  asOf: string;
  money: boolean;
  by: 'style' | 'sku';
  /** `by=style`: whether the brand has a catalog (otherwise use `by=sku`). */
  brandCatalog: boolean;
  outlets: HqStockOutletDto[];
  rows: HqStockRowDto[];
  /** Pass as `after` for the next page; null on the last one. */
  nextCursor: string | null;
  /** First page only (no `after`); null on later pages. */
  outletTotals: HqStockOutletTotalDto[] | null;
  /** First page only: per currency over the outlets. */
  byCurrency: HqStockMoneyDto[] | null;
  coverage: FranchiseCoverageSummaryDto;
  notCovered: FranchiseUncoveredOutletDto[];
}

export class HqStockResponseDto {
  stock: HqStockDto;
}

// ── RX-22: offers (scheme performance) ─────────────────────────────────

export class HqOfferOutletDto {
  businessId: string;
  name: string;
  bills: number;
  units: number;
  /** What the scheme took off there; null without revenue visibility. */
  discount: number | null;
  /** What the lines it applied to sold for, after schemes; null without revenue visibility. */
  sales: number | null;
}

export class HqOfferRowDto {
  promotionId: string;
  name: string;
  /** `brand`: one of the brand's schemes; `outlet`: an outlet's own. */
  @ApiProperty({ enum: ['outlet', 'brand'] })
  scope: 'outlet' | 'brand';
  bills: number;
  units: number;
  discount: number | null;
  sales: number | null;
  /** Per outlet, most discount first. */
  outlets: HqOfferOutletDto[];
}

export class HqOffersCurrencyDto {
  currency: string;
  rows: HqOfferRowDto[];
  /** Σ every scheme's discount (bills and sales don't add up across rows). */
  discount: number | null;
}

export class HqOffersDto {
  asOf: string;
  money: boolean;
  /** The local dates asked for (each outlet reads them on its own clock). */
  from: string;
  to: string;
  currencies: HqOffersCurrencyDto[];
  coverage: FranchiseCoverageSummaryDto;
  notCovered: FranchiseUncoveredOutletDto[];
}

export class HqOffersResponseDto {
  offers: HqOffersDto;
}
