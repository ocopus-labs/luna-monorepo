import { verticalOf, type Vertical } from '@ocopus/domain/browser';
import { businessVertical } from '$lib/i18n/vertical';
import type { CatalogPage } from './access';

/**
 * Whose words and sections a catalog screen uses (QA CAT-1/CAT-4): the
 * business's vertical; a brand catalog (HQ, no business of its own) is the
 * retail chain's (RX-40) unless the page names a type. Call it in a
 * `$derived` (it reads the page's business context).
 */
export function catalogVertical(catalog: CatalogPage, brand: boolean): Vertical {
  if (!brand) return businessVertical();
  return catalog.businessType ? verticalOf(catalog.businessType) : 'retail';
}
