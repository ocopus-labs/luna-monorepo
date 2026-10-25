import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * RX-26: GSTR-1 per GSTIN (Finance › GST › GSTR-1). The screen shows the
 * server's summary (section totals, Table 13, problems, the check against
 * the GST summary) and links the file; it never sums money. The summary has
 * no buyer or buyer GSTIN: those live only in the downloaded file.
 */

export type Gstr1Summary = Schema<'Gstr1SummaryDto'>;
export type Gstr1Section = Schema<'Gstr1SectionDto'>;
export type Gstr1DocumentRow = Schema<'Gstr1DocumentRowDto'>;
export type Gstr1Problem = Schema<'Gstr1ProblemDto'>;

export const gstr1Keys = {
  summary: (businessId: string, period: string) =>
    ['biz', businessId, 'finance', 'tax', 'gstr1', period] as const,
} as const;

export async function fetchGstr1Summary(
  client: PolicyClient,
  businessId: string,
  period: string,
): Promise<Gstr1Summary> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/tax/gstr1', {
      params: { path: { businessId }, query: { period } },
    }),
  );
  return res.summary;
}

/** Same-origin path of the GSTR-1 JSON file (the API names it). */
export function gstr1FilePath(businessId: string, period: string): string {
  const q = new URLSearchParams({ period });
  return `/api/v1/business/${encodeURIComponent(businessId)}/tax/gstr1/file?${q.toString()}`;
}
