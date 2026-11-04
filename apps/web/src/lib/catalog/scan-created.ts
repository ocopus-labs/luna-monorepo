import type { CatalogItem } from '@ocopus/client-core';
import { toast } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';
import type { CatalogPage } from './access';
import type { AfterCreate } from './scan-to-add';

type Goto = (href: string, options?: { replaceState?: boolean }) => Promise<void>;

/** The till with a just-made product to add to the cart (`?scan=` code, `&item=` id). */
export function tillReturnHref(tenant: string, item: CatalogItem, code: string): string {
  const query = new URLSearchParams({ scan: item.barcode?.trim() || code, item: item.id });
  return `${tenant}/pos?${query.toString()}`;
}

/**
 * Scan to add: a product made from a scanned code was saved. Back to the
 * till (it goes in the cart there), straight to the next scan (keep
 * scanning), or to its page with "Scan another" on the toast.
 */
export async function scannedItemCreated(
  saved: CatalogItem,
  opts: { catalog: CatalogPage; code: string; then: AfterCreate | null; goto: Goto },
): Promise<void> {
  const { catalog, code, then, goto } = opts;
  const scanAgain = `${catalog.base}/items?scan=1`;
  if (then === 'pos') {
    toast.success(m.catalog_scan_added_back_to_till({ name: saved.name }));
    await goto(tillReturnHref(catalog.tenant, saved, code), { replaceState: true });
    return;
  }
  if (then === 'scan') {
    toast.success(m.catalog_item_added_toast({ name: saved.name }));
    await goto(scanAgain, { replaceState: true });
    return;
  }
  toast.success(m.catalog_item_added_toast({ name: saved.name }), {
    action: { label: m.catalog_scan_another(), onClick: () => void goto(scanAgain) },
  });
  await goto(`${catalog.base}/items/${encodeURIComponent(saved.id)}/edit`, { replaceState: true });
}
