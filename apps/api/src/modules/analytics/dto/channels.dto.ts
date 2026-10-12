import { ApiProperty } from '@nestjs/swagger';

/** `GET …/analytics/channels`: the period read, business timezone. */
export class AnalyticsChannelsPeriodDto {
  from: string;
  to: string;
  timeZone: string;
}

/**
 * One sales channel (AG-04): an app (`kind: 'app'`, key `swiggy` | `zomato`
 * | `other`) or one of the restaurant's own sources (`kind: 'in_house'`, key
 * `pos` | `customer_qr` | `online` | `appointment`).
 */
export class AnalyticsChannelRowDto {
  key: string;
  label: string;
  @ApiProperty({ enum: ['app', 'in_house'] })
  kind: 'app' | 'in_house';
  /** Invoices (settled orders) in the period. */
  orders: number;
  /** Invoice value. */
  grossSales: number;
  /** Credit-note value of refunds made in the period. */
  refunds: number;
  /** `grossSales − refunds`. */
  netSales: number;
  /** `grossSales ÷ orders`; 0 with no orders. */
  averageOrderValue: number;
  /** Settings › Online apps; null on in-house rows and when not set. */
  commissionPct: number | null;
  /** ESTIMATE: `netSales × commissionPct`, until a settlement is uploaded. */
  estimatedCommission: number | null;
  /** ESTIMATE: `netSales − estimatedCommission`. */
  estimatedPayout: number | null;
}

export class AnalyticsChannelsTotalsDto {
  orders: number;
  grossSales: number;
  refunds: number;
  netSales: number;
}

export class AnalyticsChannelsAppsDto {
  orders: number;
  netSales: number;
  /** ESTIMATE (see `commissionIsEstimate`). */
  estimatedCommission: number;
}

export class AnalyticsChannelsResponseDto {
  period: AnalyticsChannelsPeriodDto;
  currency: string;
  asOf: string;
  rows: AnalyticsChannelRowDto[];
  totals: AnalyticsChannelsTotalsDto;
  /** The app rows summed. */
  apps: AnalyticsChannelsAppsDto;
  /** Always true in phase A: commission is the owner's %, not a settlement. */
  commissionIsEstimate: boolean;
}
