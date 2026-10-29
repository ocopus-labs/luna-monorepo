import { goto } from '$app/navigation';
import { page } from '$app/state';
import { tableStateToSearchParams } from '@ocopus/ui';

/**
 * URL filters for the purchasing lists (UI-4c): a filter change replaces
 * the history entry and goes back to page 1; Clear filters drops them all.
 * The table's own search and page are `q` / `page` (`searchParamsToTableState`).
 */
export function setListParam(key: string, value: string | null, fallback = ''): void {
  const url = new URL(page.url);
  if (value && value !== fallback) url.searchParams.set(key, value);
  else url.searchParams.delete(key);
  url.searchParams.delete('page');
  void goto(`${url.pathname}${url.search}`, {
    replaceState: true,
    keepFocus: true,
    noScroll: true,
  });
}

export function clearListParams(keys: readonly string[]): void {
  const url = new URL(page.url);
  for (const k of [...keys, 'q', 'page']) url.searchParams.delete(k);
  void goto(`${url.pathname}${url.search}`, { keepFocus: true, noScroll: true });
}

type UrlState = Parameters<typeof tableStateToSearchParams>[0];

/**
 * A server `DataTable`'s `onStateChange` that writes search and page to the
 * URL; a new search goes back to page 1 (and replaces the history entry).
 */
export function tableUrlSync(options: Parameters<typeof tableStateToSearchParams>[1]) {
  return (next: UrlState, previous: UrlState): void => {
    const reset = next.globalFilter !== previous.globalFilter;
    const pagination =
      reset && next.pagination ? { ...next.pagination, pageIndex: 0 } : next.pagination;
    const search = tableStateToSearchParams(
      { ...next, pagination },
      options,
      page.url.searchParams,
    );
    void goto(`?${search}`, { keepFocus: true, noScroll: true, replaceState: reset });
  };
}
