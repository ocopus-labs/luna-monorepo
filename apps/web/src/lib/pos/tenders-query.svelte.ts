import {
  fetchSettingsBusiness,
  settingsKeys,
  tendersFromSettings,
  type ManualTender,
} from '@ocopus/client-core';
import { createQuery } from '@ocopus/client-core/svelte';
import { browserStaffClient } from '$lib/session/staff';

/** Payment methods change rarely; Settings › Payment methods updates the cache on save. */
const TENDERS_STALE_MS = 5 * 60_000;

/**
 * The manual tenders the till and "Take payment" offer, from the business's
 * `settings.paymentMethods` (Q66, POS-FR-35, ORD-FR-22).
 *
 * A query, not a route load (perf PR 5, plan §2.1.6): the Orders and POS
 * loads used to wait for `GET /business/:id` before the page's own queries
 * could start, on every entry. It shares Settings' key and parser
 * (`settingsKeys.business`), so a save there (`setQueryData`) reaches an
 * open till at once. Until it answers, or if it fails, cash, card and UPI,
 * exactly as the load's fallback was; by the time anyone can pay, the read
 * is long back.
 */
export function useTenders(input: () => { businessId: string | null; enabled: boolean }) {
  const query = createQuery(() => {
    const { businessId, enabled } = input();
    return {
      queryKey: settingsKeys.business(businessId ?? ''),
      queryFn: () => fetchSettingsBusiness(browserStaffClient(), businessId!),
      staleTime: TENDERS_STALE_MS,
      enabled: enabled && !!businessId,
    };
  });
  return {
    get current(): ManualTender[] {
      if (!input().enabled) return [];
      return tendersFromSettings(query.data?.paymentMethods ?? null);
    },
    /**
     * QA-F2 (POS-5): UPI is on with a VPA, so the payment QR can be drawn.
     * False until the read answers: no QR request that would only be refused.
     */
    get upiQrReady(): boolean {
      return input().enabled && query.data?.upiQrReady === true;
    },
    /** QA-F2 (POS-7): the stored invoice series (null until the read answers). */
    get invoiceSeries() {
      return query.data?.invoiceSeries ?? null;
    },
  };
}
