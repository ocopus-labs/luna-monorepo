import {
  AnalyticsAverageFigureDto,
  AnalyticsComparisonDto,
  AnalyticsCountFigureDto,
  AnalyticsExcludedDto,
  AnalyticsMoneyFigureDto,
  AnalyticsRangeDto,
} from './home.dto';

export class OwnerHomeHourDto {
  /** 0–23 on the business clock. */
  hour: number;
  /** Net sales in the hour by the headline's rule (CQ-5), business currency. */
  value: number;
  /** The same hour on the comparison day. */
  previousValue: number;
}

export class OwnerHomeTablesDto {
  occupied: number;
  total: number;
}

/**
 * `GET /business/:businessId/owner-home/today` (NAT-08, native-apps-brief
 * §2.2): today's figures for Owner home, from the same definitions as the
 * analytics overview. Business day and currency are the outlet's own;
 * other-currency rows are excluded and counted, never summed in.
 */
export class OwnerHomeTodayDto {
  asOf: string;
  /** Today's business day (`from` = `to`) in the outlet's timezone. */
  range: AnalyticsRangeDto;
  currency: string;
  comparison: AnalyticsComparisonDto;
  /** M1: bills settled today minus refunds made today. */
  netSales: AnalyticsMoneyFigureDto;
  /** M8. */
  bills: AnalyticsCountFigureDto;
  /** M9: gross ÷ bills; null with no bills. */
  averageBill: AnalyticsAverageFigureDto;
  /** M10: orders placed today (not cancelled). */
  orders: number;
  /** Orders open right now. */
  openOrders: number;
  /** QR and online orders waiting for someone to accept them. */
  pendingOrders: number;
  /** Null when the business doesn't use tables. */
  tables: OwnerHomeTablesDto | null;
  /** Today by hour (placed time), with the comparison day's values. */
  hours: OwnerHomeHourDto[];
  /** The current hour on the business clock. */
  currentHour: number;
  /** Usual trading hours over the last 4 weeks; null with no orders. */
  tradingHours: OwnerHomeTradingHoursDto | null;
  excluded: AnalyticsExcludedDto;
}

export class OwnerHomeTradingHoursDto {
  first: number;
  last: number;
}
