import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ScheduledPromotionRuleDto } from 'src/lib/promotions';

export class OfflineTaxContextDto {
  @ApiProperty({
    enum: ['regime', 'flat'],
    description:
      '`regime`: per-line rates from the tax regime; `flat`: the business rate.',
  })
  mode: 'regime' | 'flat';
  @ApiPropertyOptional({ description: 'Tax regime id (`in_gst`, …).' })
  regime?: string;
  @ApiPropertyOptional() regionCode?: string;
  @ApiPropertyOptional() placeOfSupply?: string;
  @ApiPropertyOptional({
    description:
      'TAX-2: item prices include the tax (back-calculated; the customer pays the price). Absent = they exclude it.',
  })
  pricesIncludeTax?: boolean;
}

/**
 * `GET /business/:businessId/sync/pricing` (OFF-04, offline-write-brief §3.8):
 * the inputs a shared till needs to estimate a walk-in bill offline, as the
 * server would price it with no customer. Kept on the device beside the
 * offline grant; never a source of truth (the server re-prices at sync).
 */
export class OfflinePricingKitDto {
  @ApiProperty({ type: OfflineTaxContextDto })
  tax: OfflineTaxContextDto;
  @ApiProperty({ description: "The regime's default rate, percent." })
  regimeDefaultRate: number;
  @ApiProperty({ description: 'The business flat tax rate, percent.' })
  flatRate: number;
  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: 'Service charge, percent of the subtotal; null = none.',
  })
  serviceChargeRate: number | null;
  @ApiProperty({ description: 'The tax settings version it was computed at.' })
  taxVersion: number;
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      'OFF-05a: the public tracking URL prefix; the provisional bill prints it with the tracking token of the order. Null when no public origin is configured.',
  })
  trackingBase: string | null;
  @ApiProperty({
    description:
      'CQ-23 (PD-14): the business runs a kitchen screen (KDS on and on its plan). False: a paid takeaway, online or tableless dine-in order closes as it is paid; true: once the kitchen is done with it.',
  })
  kitchenDisplay: boolean;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'boolean' },
    description:
      'TAX-2: per-item exceptions to `tax.pricesIncludeTax`, by menu item id (`true` = the price includes the tax). Absent = none.',
  })
  priceInclusion?: Record<string, boolean>;
  @ApiPropertyOptional({
    type: [ScheduledPromotionRuleDto],
    description:
      "RX-21: the business's schemes with their validity windows (Promotions on); the device applies the ones running at each capture. Absent = none.",
  })
  promotions?: ScheduledPromotionRuleDto[];
  @ApiPropertyOptional({
    description:
      "RX-21: the business's UTC offset now, in minutes (IST = 330): the zone the scheme windows are read in.",
  })
  utcOffsetMinutes?: number;
}
