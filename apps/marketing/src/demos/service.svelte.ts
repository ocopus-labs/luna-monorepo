import { initialState, type ServiceState } from './service-core';

/**
 * The shared "service" store (M4): one reactive state for all four demos.
 * Every island imports this one module, so they share it after hydration.
 * The initial state is deterministic, so the static HTML Astro renders at
 * build is exactly what each island hydrates over.
 */
export const service: ServiceState = $state(initialState());

export type DemoName = 'pos' | 'kds' | 'tables' | 'qr';

/** Analytics hook (src/scripts/site.ts listens); never carries free text or PII. */
export function track(name: string, props?: Record<string, string>): void {
  if (typeof document === 'undefined') return;
  document.dispatchEvent(new CustomEvent('mkt:track', { detail: { name, props } }));
}

const started = new Set<DemoName>();
/** `demo_start` once per demo per page view. */
export function started_(demo: DemoName): void {
  if (started.has(demo)) return;
  started.add(demo);
  track('demo_start', { demo });
}

/** Scroll another demo into view (the "see it in the kitchen" links). */
export function reveal(id: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}
