import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * RX-27: GSTR-3B per GSTIN (Finance › GST › GSTR-3B). The screen shows the
 * server's tables (3.1, 3.1.1, 3.2, 4, 5, 6.1), its problems and the check
 * against GSTR-1; it never sums money. The summary has no supplier: those
 * live only in the ITC register CSV.
 */

export type Gstr3bSummary = Schema<'Gstr3bSummaryDto'>;
export type Gstr3bProblem = Schema<'Gstr3bProblemDto'>;
export type Gstr3bTax = Schema<'Gstr3bTaxDto'>;
export type Gstr3bPaymentRow = Schema<'Gstr3bPaymentRowDto'>;

export const gstr3bKeys = {
  summary: (businessId: string, period: string) =>
    ['biz', businessId, 'finance', 'tax', 'gstr3b', period] as const,
} as const;

export async function fetchGstr3bSummary(
  client: PolicyClient,
  businessId: string,
  period: string,
): Promise<Gstr3bSummary> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/tax/gstr3b', {
      params: { path: { businessId }, query: { period } },
    }),
  );
  return res.summary;
}

const path = (businessId: string, tail: string, period: string) =>
  `/api/v1/business/${encodeURIComponent(businessId)}/tax/gstr3b${tail}?${new URLSearchParams({ period }).toString()}`;

/** Same-origin path of the GSTR-3B reference JSON (the API names it). */
export function gstr3bFilePath(businessId: string, period: string): string {
  return path(businessId, '/file', period);
}

/** Same-origin path of the month's purchase / ITC register CSV. */
export function itcRegisterPath(businessId: string, period: string): string {
  return path(businessId, '/itc-register', period);
}
