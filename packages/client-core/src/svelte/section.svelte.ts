import {
  toSectionState,
  type SectionOptions,
  type SectionSource,
  type SectionState,
} from '../section/section-state';

/**
 * Rune binding for section states: derive the §6.1 state from a query (or any
 * `{ status, data, error }` source) reactively. View state is derived, never
 * snapshotted (`FND-FR-33`).
 *
 * ```svelte
 * const orders = createQuery(() => ({ queryKey, queryFn }));
 * const section = sectionState(() => orders);
 * // section.current.status === 'loading' | 'error' | …
 * ```
 */
export function sectionState<T>(
  source: () => SectionSource<T>,
  options: () => SectionOptions<T> = () => ({}),
): { readonly current: SectionState<T> } {
  const current = $derived(toSectionState(source(), options()));
  return {
    get current() {
      return current;
    },
  };
}
