/**
 * A map component's asset: the caller's preloaded one, else fetched
 * (`loadGeo`) whenever the map changes, with a failure the frame shows as
 * an error with Retry.
 */
import { loadGeo } from './assets';
import type { GeoAsset, GeoMapName } from '../options/geo-shape';

export interface GeoAssetState {
  readonly asset: GeoAsset | null;
  readonly failed: boolean;
  retry(): void;
}

export function useGeoAsset(
  name: () => GeoMapName,
  preloaded: () => GeoAsset | undefined,
): GeoAssetState {
  let fetched = $state.raw<GeoAsset | null>(null);
  let failed = $state(false);
  let attempt = $state(0);

  $effect(() => {
    const want = name();
    void attempt;
    if (preloaded()) return;
    let live = true;
    fetched = null;
    failed = false;
    loadGeo(want)
      .then((a) => {
        if (live) fetched = a;
      })
      .catch(() => {
        if (live) failed = true;
      });
    return () => {
      live = false;
    };
  });

  return {
    get asset() {
      return preloaded() ?? fetched;
    },
    get failed() {
      return !preloaded() && failed;
    },
    retry() {
      attempt += 1;
    },
  };
}
