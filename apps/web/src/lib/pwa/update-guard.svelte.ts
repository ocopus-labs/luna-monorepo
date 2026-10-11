import { SvelteSet } from 'svelte/reactivity';

/**
 * Work that must not be interrupted by an update reload (pwa-brief §5.2,
 * D-A8). A surface registers a predicate while it is mounted; while any
 * predicate is true the update toast says "We'll reload when this order is
 * done", and a tapped "Reload when done" waits until all are false.
 */
const guards = new SvelteSet<() => boolean>();

/** Call from a component: `busy` is read reactively while it is mounted. */
export function deferUpdatesWhile(busy: () => boolean): void {
  $effect(() => {
    guards.add(busy);
    return () => guards.delete(busy);
  });
}

/** True while any mounted surface is mid-work. Reactive. */
export function updateDeferred(): boolean {
  for (const busy of guards) if (busy()) return true;
  return false;
}
