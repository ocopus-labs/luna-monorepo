import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { AnalyticsRangeDto, AnalyticsRangeQueryDto } from './home.dto';

/**
 * RX-33: sales and commission by salesperson, and sales by variant
 * (retail rollup dimensions). Money in each row's own currency; rows are
 * grouped per currency and never added across. Sales are by invoice time
 * and gross of returns; commission is on the payroll clock (earned when the
 * order was placed, reversed when goods came back), net of returns.
 */

export class SalespersonCommissionDto {
  /** Commission earned in the range (`staff_commissions`, by `earned_at`: when the order was placed). */
  earned: number;
  /** Reversed by returns made in the range (a positive figure). */
  reversed: number;
  /** earned − reversed. */
  net: number;
  /** Earning lines in the range. */
  lines: number;
}

export class SalespersonSalesRowDto {
  /** The salesperson's user id; null: lines sold with no salesperson. */
  staffId: string | null;
  /**
   * From the current user record; "Removed staff" when they are no longer a
   * member, "No salesperson" for the null row.
   */
  name: string;
  quantity: number;
  /** Σ gross line value (`totalPrice`): before any discount, excl. tax. */
  grossValue: number;
  /** Σ line discounts and scheme shares on those lines. */
  lineDiscounts: number;
  /** grossValue − lineDiscounts (order discount, tax and refunds not apportioned). */
  netValue: number;
  /** Distinct items (styles) sold. */
  items: number;
  commission: SalespersonCommissionDto;
}

export class SalespersonSalesCurrencyDto {
  currency: string;
  rows: SalespersonSalesRowDto[];
  totalQuantity: number;
  totalGrossValue: number;
  totalLineDiscounts: number;
  totalNetValue: number;
  totalCommission: number;
}

export class SalespersonSalesResponseDto {
  asOf: string;
  /** The business currency (listed first in `currencies`). */
  currency: string;
  range: AnalyticsRangeDto;
  /** One bucket per currency with sales or commission in the range. */
  currencies: SalespersonSalesCurrencyDto[];
  /** Closed days served from the rollup (the rest were read live). */
  rolledDays: number;
}

export class SalesVariantsQueryDto extends AnalyticsRangeQueryDto {
  /** One salesperson's user id; `none` = lines with no salesperson. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  staffId?: string;

  /** One item (style) key: a catalog item id or `name:<name>`. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  item?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{1,3}$/, { message: 'limit must be a whole number' })
  limit?: string;
}

export class SalesVariantRowDto {
  /** The item (style) key: a catalog item id, or `name:<name>`. */
  itemKey: string;
  menuItemId: string | null;
  itemName: string | null;
  /** Null: lines sold without a variant. */
  variantId: string | null;
  /** The latest label (`M / Navy`) and SKU the variant was sold under. */
  variantLabel: string | null;
  sku: string | null;
  quantity: number;
  grossValue: number;
  lineDiscounts: number;
  netValue: number;
}

export class SalesVariantsCurrencyDto {
  currency: string;
  rows: SalesVariantRowDto[];
  /** Rows with sales before the limit. */
  count: number;
}

export class SalesVariantsResponseDto {
  asOf: string;
  currency: string;
  range: AnalyticsRangeDto;
  currencies: SalesVariantsCurrencyDto[];
  rolledDays: number;
}
