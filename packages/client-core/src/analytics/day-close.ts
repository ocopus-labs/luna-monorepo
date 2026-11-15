import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * CQ-21 (R-19): the day close ("Z report") for one business day, MANAGER
 * and above (STAFF and ACCOUNTANT get a 403). Every figure is the server's;
 * the key is `reportKeys.dayClose`.
 */

export type DayCloseData = Schema<'DayCloseResponseDto'>;
export type DayCloseDrawer = Schema<'DayCloseDrawerDto'>;
export type DayCloseTaxRate = Schema<'DayCloseTaxRateDto'>;

/** `date` is a business-zone `YYYY-MM-DD` key. */
export async function fetchDayClose(
  client: PolicyClient,
  businessId: string,
  date: string,
): Promise<DayCloseData> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/analytics/day-close', {
      params: { path: { businessId }, query: { date } },
    }),
  );
}
