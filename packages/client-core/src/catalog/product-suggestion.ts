import { unwrap, type Schema } from '@ocopus/contract';
import { suggestibleGtin } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';

/**
 * Product details on scan (scan-product-suggestion): a new product started
 * from an unknown barcode asks the public product databases (Open Food
 * Facts and its siblings) through our API. Nothing is saved by asking.
 */
export type ProductSuggestion = Schema<'ProductSuggestionDto'>;

/** True for a code the API would look up (8–14 digits, valid, not in-store). */
export const canSuggestProduct = (code: string): boolean => suggestibleGtin(code) !== null;

/** The suggestion for `code`, or `null` (none found, or not a code we look up). */
export async function fetchProductSuggestion(
  client: PolicyClient,
  businessId: string,
  code: string,
): Promise<ProductSuggestion | null> {
  const gtin = suggestibleGtin(code);
  if (!gtin) return null;
  const result = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/catalog/product-suggestion', {
      params: { path: { businessId }, query: { code: gtin } },
    }),
  );
  return result.suggestion ?? null;
}

/**
 * Copy the suggestion's photo into our storage (the item is being saved
 * with it): the API fetches it from the source and stores it through the
 * catalog upload. Returns our URL and the credit to keep on the item.
 */
export async function copySuggestedPhoto(
  client: PolicyClient,
  businessId: string,
  code: string,
): Promise<{ url: string; credit: string }> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/catalog/product-suggestion/photo', {
      params: { path: { businessId } },
      body: { code },
    }),
  );
}
