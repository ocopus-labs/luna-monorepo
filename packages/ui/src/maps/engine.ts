import type * as MapboxGl from 'mapbox-gl';

/**
 * Mapbox GL JS, imported only when a map is about to draw: its own lazy
 * chunk (~510 KB gz with its worker, GL JS 3.34), never in a first-render chunk
 * (`apps/web/scripts/check-lazy-vendors.mjs` fails the build otherwise).
 * The stylesheet comes with it, plus our control overrides (`maps.css`:
 * 44 px buttons, token colours, a visible focus ring).
 */
export type MapboxModule = typeof MapboxGl;

let pending: Promise<MapboxModule> | null = null;

export function loadMapbox(): Promise<MapboxModule> {
  pending ??= Promise.all([
    import('mapbox-gl'),
    import('mapbox-gl/dist/mapbox-gl.css'),
    import('./maps.css'),
  ])
    .then(([mod]) => ((mod as unknown as { default?: MapboxModule }).default ?? mod) as MapboxModule)
    .catch((error: unknown) => {
      // A failed chunk (offline before it was cached, a deploy in between)
      // may load on the next try.
      pending = null;
      throw error;
    });
  return pending;
}
