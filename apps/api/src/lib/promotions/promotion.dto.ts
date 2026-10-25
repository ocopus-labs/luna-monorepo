import { ApiProperty } from '@nestjs/swagger';
import { PROMOTION_KINDS, type PromotionKind } from '@ocopus/domain';

/**
 * RX-21: schemes as the API returns them (orders' pricing, the offline
 * pricing kit, Settings › Promotions). OpenAPI shapes only.
 */

/** What a scheme matches (empty = every line). */
export class PromotionTargetDto {
  @ApiProperty({ type: [String], required: false })
  categoryIds?: readonly string[];
  /** Items (a clothing style is an item with variants). */
  @ApiProperty({ type: [String], required: false })
  menuItemIds?: readonly string[];
  @ApiProperty({ type: [String], required: false })
  variantIds?: readonly string[];
}

export class PromotionTierDto {
  /** The value of the covered lines (after item schemes) from which it applies. */
  minSubtotal: number;
  @ApiProperty({ enum: ['percentage', 'fixed'] })
  type: 'percentage' | 'fixed';
  value: number;
}

/** A scheme as pricing reads it. */
export class PromotionRuleDto {
  id: string;
  name: string;
  @ApiProperty({ enum: PROMOTION_KINDS })
  kind: PromotionKind;
  target?: PromotionTargetDto;
  /** `percent_off`: percent; `amount_off`: amount off each unit. */
  value?: number;
  buyQty?: number;
  getQty?: number;
  /** Percent off the "get" units (100 = free). */
  getPercent?: number;
  bundleQty?: number;
  bundlePrice?: number;
  @ApiProperty({ type: () => [PromotionTierDto], required: false })
  tiers?: readonly PromotionTierDto[];
  /** Combines with other schemes. */
  stackable?: boolean;
  /** Higher first on a tie. */
  priority?: number;
}

/** A scheme with its validity window (local time in the business's zone). */
export class ScheduledPromotionRuleDto extends PromotionRuleDto {
  /** `YYYY-MM-DD`, inclusive. */
  startsOn?: string | null;
  /** `YYYY-MM-DD`, inclusive. */
  endsOn?: string | null;
  /** 0 = Sunday … 6 = Saturday; absent = every day. */
  @ApiProperty({ type: [Number], required: false })
  days?: readonly number[];
  /** `HH:MM`. */
  fromTime?: string | null;
  /** `HH:MM`, exclusive. */
  toTime?: string | null;
}

/** A scheme an order applied and what it took off. */
export class AppliedPromotionDto extends PromotionRuleDto {
  amount: number;
}
