import type { GstAccess } from '$lib/finance/access';

export type GstNavPage = 'summary' | 'gstr1' | 'gstr3b' | 'gstr2b' | 'einvoice' | 'eway';

export interface GstNavTab {
  id: GstNavPage;
  href: string;
  current: boolean;
}

/** The pages that show one month (`?month=YYYY-MM`). */
const MONTHLY: ReadonlySet<GstNavPage> = new Set(['summary', 'gstr1', 'gstr3b', 'gstr2b']);

/**
 * QA ACC-6: the GST tabs the caller may open, in filing order, with the
 * month on screen carried to the monthly pages.
 */
export function gstNavTabs(
  tenant: string,
  access: GstAccess,
  current: GstNavPage,
  month: string | null,
): GstNavTab[] {
  const pages: Array<[GstNavPage, string, boolean]> = [
    ['summary', '/gst', access.read],
    ['gstr1', '/gst/gstr1', access.gstr1],
    ['gstr3b', '/gst/gstr3b', access.gstr3b],
    ['gstr2b', '/gst/gstr2b', access.gstr2b],
    ['einvoice', '/gst/einvoice', access.einvoice.read],
    ['eway', '/gst/eway-bill', access.ewayBill.read],
  ];
  const valid = month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : null;
  return pages
    .filter(([, , allowed]) => allowed)
    .map(([id, path]) => ({
      id,
      href: `${tenant}${path}${valid && MONTHLY.has(id) ? `?month=${valid}` : ''}`,
      current: id === current,
    }));
}
