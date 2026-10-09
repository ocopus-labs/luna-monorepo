import { browser } from '$app/environment';

/** A reactive media query (false on the server and before mount). */
export function useMedia(query: string): { readonly matches: boolean } {
  let matches = $state(false);
  $effect(() => {
    if (!browser || !window.matchMedia) return;
    const m = window.matchMedia(query);
    matches = m.matches;
    const on = (e: MediaQueryListEvent) => (matches = e.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  });
  return {
    get matches() {
      return matches;
    },
  };
}

/** True while typing in a field: page shortcuts stay quiet. */
export function inField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return (
    el.isContentEditable ||
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) ||
    !!el.closest('[role="dialog"]')
  );
}
