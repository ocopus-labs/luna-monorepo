import { goto } from '$app/navigation';

/**
 * Change the expense view's query (`date`, `status`, `category`, `page`,
 * `expense`, …) in place. Filters reset paging; opening a sheet is a history
 * entry so Back closes it.
 */
export function setQuery(current: URL, next: Record<string, string | null>, resetPage = true) {
  const url = new URL(current);
  for (const [k, v] of Object.entries(next)) {
    if (v === null || v === '') url.searchParams.delete(k);
    else url.searchParams.set(k, v);
  }
  if (resetPage && !('page' in next) && !('expense' in next)) url.searchParams.delete('page');
  void goto(`${url.pathname}${url.search}`, {
    replaceState: !('expense' in next),
    keepFocus: true,
    noScroll: true,
  });
}

/** The href of one status tab, keeping the other filters and dropping the page. */
export function tabHref(current: URL, key: string, value: string | null): string {
  const url = new URL(current);
  url.searchParams.delete('page');
  url.searchParams.delete('expense');
  if (value) url.searchParams.set(key, value);
  else url.searchParams.delete(key);
  return `${url.pathname}${url.search}`;
}
