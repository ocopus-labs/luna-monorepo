import { page } from '$app/state';
import { verticalOf, type Vertical } from '@ocopus/domain/browser';

/**
 * The business's vertical (I18N-1): which nouns a screen uses. Pass it to
 * `noun(kind, vertical)` (`@ocopus/i18n/nouns`) and to every message with a
 * `vertical` input (`m.catalog_ro_view({ vertical })`).
 *
 * Read from the tenant layout's business context (`{ context: { business:
 * { type } } }`), like `$lib/flags`. Outside a business (account screens,
 * Storybook) it is `restaurant`, the words every screen used before I18N-1;
 * inside one, an unknown type is `default` (`verticalOf`).
 */

/** The vertical of the business in a layout's data. */
export function verticalFrom(data: unknown): Vertical {
  const context =
    data && typeof data === 'object' ? (data as { context?: unknown }).context : undefined;
  const business =
    context && typeof context === 'object'
      ? (context as { business?: unknown }).business
      : undefined;
  const type =
    business && typeof business === 'object' ? (business as { type?: unknown }).type : undefined;
  return typeof type === 'string' ? verticalOf(type) : 'restaurant';
}

/** The current page's vertical (read during render, in a `$derived` or a handler). */
export function businessVertical(): Vertical {
  return verticalFrom(page.data);
}
