import { goto } from '$app/navigation';

/**
 * Admin list filters live in the URL so a view can be shared. Setting one
 * resets the page unless `keepPage`; empty values are removed.
 */
export function setUrlParams(
  current: URL,
  next: Record<string, string | null>,
  keepPage = false,
): void {
  const url = new URL(current);
  for (const [k, v] of Object.entries(next)) {
    if (v) url.searchParams.set(k, v);
    else url.searchParams.delete(k);
  }
  if (!keepPage) url.searchParams.delete('page');
  void goto(`${url.pathname}${url.search}`, {
    replaceState: true,
    keepFocus: true,
    noScroll: true,
  });
}

export const pageParam = (url: URL) =>
  Math.max(1, Number(url.searchParams.get('page') ?? '1') || 1);
