import { boardBlockOfError, fetchDisplayQueue, type BoardBlock } from '@ocopus/client-core';
import { serverPublicClient } from '$lib/server/display';
import { adoptPalette } from '$lib/server/store';
import type { PageServerLoad } from './$types';

/**
 * The public order board's first paint (public-display-tracking-brief
 * §4.1.1). Public route: no session is read, and the API call carries no
 * cookie, so the server sees exactly what any passer-by would (BE-PUB-01).
 * The business palette paints the first response; a TV starts dark unless
 * `?theme=light` (D9). `no-store`, `no-referrer` and `noindex` (§7.5; the
 * headers are set in `hooks.server.ts`).
 *
 * Every failure renders in place (not found, unavailable, paused for
 * maintenance, or unreachable); the page recovers by itself and never
 * redirects (D16).
 */
export const load: PageServerLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'no-store' });
  const asked = event.url.searchParams.get('theme');
  const themeParam: 'dark' | 'light' | null = asked === 'light' || asked === 'dark' ? asked : null;
  event.locals.surfaceTheme = themeParam ?? 'dark';

  try {
    const queue = await fetchDisplayQueue(serverPublicClient(event), event.params.slug);
    adoptPalette(event.locals, queue.palette);
    return { slug: event.params.slug, queue, block: null, themeParam, palette: queue.palette };
  } catch (err) {
    // An unreachable API is a failed poll, not a state: the client retries.
    const block: BoardBlock | null = boardBlockOfError(err);
    return { slug: event.params.slug, queue: null, block, themeParam };
  }
};
