import {
  booksCurrency,
  booksKeys,
  dateKey,
  fetchLedgerOverview,
  type LedgerOverview,
} from '@ocopus/client-core';
import { createQuery } from '@ocopus/client-core/svelte';
import { page } from '$app/state';
import { browserStaffClient } from '$lib/session/staff';
import { financePage, type BooksAccess, type FinancePage } from '../access';

type BooksData = Parameters<typeof financePage>[0] & { books?: BooksAccess | null };

/**
 * What every Books screen starts from (RX-30): the finance page, the books
 * access, the overview (currencies with entries, today on the business
 * calendar, the period lock; one cached query shared by every tab) and the
 * report currency from the URL (falls back to the business currency).
 */
export function useBooks(data: () => BooksData) {
  const client = browserStaffClient();
  const p = $derived<FinancePage | null>(financePage(data()));
  const access = $derived<BooksAccess | null>(data().books ?? null);
  const overview = createQuery(() => ({
    queryKey: booksKeys.overview(p?.businessId ?? ''),
    queryFn: (): Promise<LedgerOverview> => fetchLedgerOverview(client, p!.businessId),
    enabled: !!p && !!access?.read,
  }));
  const today = $derived(
    overview.data?.today ?? (p ? dateKey(Date.now(), { timeZone: p.timezone }) : ''),
  );
  const currency = $derived(booksCurrency(page.url.searchParams, overview.data));
  const hasEntries = $derived((overview.data?.currencies.length ?? 0) > 0);
  return {
    client,
    overview,
    get p() {
      return p;
    },
    get access() {
      return access;
    },
    get today() {
      return today;
    },
    get currency() {
      return currency;
    },
    /** Reports may load: the books are readable, hold entries and a currency is known. */
    get ready() {
      return !!p && !!access?.read && hasEntries && !!currency;
    },
  };
}
