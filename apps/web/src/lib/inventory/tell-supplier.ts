/** The query flag that opens the "Tell the supplier" step after "Save & send" (CQ-17b). */
export const TELL_PARAM = 'tell';

/**
 * The PO page's address without `?tell=1` (path, other params and hash
 * kept), or `null` when it isn't there, so the step's first use or dismissal
 * can replace the history entry and a reload doesn't reopen it.
 */
export function withoutTellParam(url: URL): string | null {
  if (!url.searchParams.has(TELL_PARAM)) return null;
  const next = new URL(url);
  next.searchParams.delete(TELL_PARAM);
  return `${next.pathname}${next.search}${next.hash}`;
}
