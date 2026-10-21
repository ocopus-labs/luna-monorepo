import { page } from '$app/state';
import {
  productFlagsFrom,
  type ProductFlagKey,
  type ProductFlagValue,
} from '@ocopus/domain/browser';

/**
 * Product flags (PostHog plan §1.6): the values the API evaluated for this
 * person in this business, delivered on the business context the tenant
 * layout already loads (and kept in the saved shell for an offline start).
 * Reading one sends nothing. Outside a business, or before the context has
 * flags, every flag is its `PRODUCT_FLAGS` default.
 *
 * A flag is a rollout switch, never a permission or an entitlement: gate
 * what a person may do on the capability set (`$lib/access`), never here.
 */

/** `key` from a layout's data (`{ context: BusinessContext }`), else its default. */
export function flagFrom<K extends ProductFlagKey>(data: unknown, key: K): ProductFlagValue<K> {
  const context =
    data && typeof data === 'object' ? (data as { context?: unknown }).context : undefined;
  const flags =
    context && typeof context === 'object' ? (context as { flags?: unknown }).flags : undefined;
  return productFlagsFrom(flags)[key];
}

/** `key` for the current page (read during render or in a handler). */
export function flag<K extends ProductFlagKey>(key: K): ProductFlagValue<K> {
  return flagFrom(page.data, key);
}
