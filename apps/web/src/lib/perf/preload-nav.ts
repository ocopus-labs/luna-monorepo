import { preloadCode } from '$app/navigation';
import type { ShellNav } from '$lib/nav/tenant-nav';
import { idle, whenQuiet } from './idle';

/**
 * Perf PR 4: once the first screen has settled, load the code of every nav
 * destination in the background, one at a time at idle, so the first tap on
 * Tables or Menu doesn't wait for its chunk to download and compile (on the
 * tablet that was most of a first visit). Code only: no data is loaded, so
 * nothing is requested from the API. Each route once per page load.
 */

const loaded = new Set<string>();

/** The nav's destinations a person can open (locked items lead to an upsell, not a screen). */
export function navCodeTargets(nav: ShellNav, current: string): string[] {
  const out: string[] = [];
  for (const group of nav.groups) {
    for (const item of group.items) {
      if (item.visibility !== 'shown' || item.href === current || out.includes(item.href)) continue;
      out.push(item.href);
    }
  }
  return out;
}

export async function preloadNavCode(
  hrefs: readonly string[],
  queryClient: { isFetching: () => number },
  stopped: () => boolean,
  load: (href: string) => Promise<void> = (href) => preloadCode(href),
): Promise<void> {
  await whenQuiet(queryClient);
  for (const href of hrefs) {
    if (stopped()) return;
    if (loaded.has(href)) continue;
    loaded.add(href);
    await idle();
    await load(href).catch(() => undefined);
  }
}
