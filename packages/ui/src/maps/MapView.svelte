<script lang="ts" module>
  export type MapStart = 'visible' | 'interaction';
  /** `idle`: not loaded (the preview, if any); `ready`: the live map is drawn. */
  export type MapPhase = 'idle' | 'loading' | 'ready' | 'failed' | 'offline';
</script>

<script lang="ts">
  import type { Map as MapboxMap } from 'mapbox-gl';
  import { onMount, untrack, type Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import { pageIsDark, publicToken, staticMapUrl, type LatLng } from './config';
  import { loadMapbox, type MapboxModule } from './engine';
  import { applyTheme, createMap, moveMap } from './create-map';
  import { setMapContext } from './context';

  /**
   * The one Mapbox GL host every live map draws through (maps-plan §3,
   * MAP-1), mirroring `EChart`:
   *
   * - **Cost guard.** The engine chunk and the map (one billed map load)
   *   start only when the box scrolls near view (`start="visible"`), or only
   *   when the person asks for the map (`start="interaction"`: a static
   *   preview, or a placeholder, with a "Show map" button). A page that
   *   never shows the map pays nothing.
   * - India's worldview, our basemap settings, labelled 44 px controls,
   *   keyboard pan and zoom on the focused map, no rotation, reduced motion
   *   (jumps, never flights), the theme followed live, attribution kept.
   * - A calm failure state (no WebGL, a bad token, the style didn't load)
   *   with Retry, and an offline state: the map needs a connection.
   *
   * The caller drives the map through `onReady` (markers, events) and gives
   * a text equivalent of what it shows (`description`).
   */
  interface Props {
    /** Public `pk.` token; anything else renders the failure state. */
    token: string;
    /** Style URL override (`PUBLIC_MAPBOX_STYLE`); default Mapbox Standard. */
    style?: string | null;
    center: LatLng;
    zoom: number;
    /** The map's accessible name. */
    label: string;
    /** A text equivalent of what the map shows (read with the map). */
    description?: string;
    /** Sizing classes; the box keeps them before drawing. */
    class?: string;
    start?: MapStart;
    /** With `start="interaction"`: the activate button's words. */
    activateLabel?: string;
    keyboard?: boolean;
    scrollZoom?: boolean;
    controls?: boolean;
    /** Drawn over the map and the preview (a pin, a hint), given the phase. */
    overlay?: Snippet<[MapPhase]>;
    /** Map primitives (`MapMarker`, `RouteLine`, `ZoneLayer`): rendered once the map is ready. */
    children?: Snippet;
    /** The map is ready: add markers and events. May return a cleanup. */
    onReady?: (map: MapboxMap, gl: MapboxModule) => void | (() => void);
    onActivate?: () => void;
  }

  let {
    token,
    style = null,
    center,
    zoom,
    label,
    description,
    class: className,
    start = 'visible',
    activateLabel,
    keyboard = true,
    scrollZoom = false,
    controls = true,
    overlay,
    children,
    onReady,
    onActivate,
  }: Props = $props();

  const uid = $props.id();
  const descriptionId = `map-desc-${uid}`;
  let box: HTMLDivElement;
  let host: HTMLDivElement;
  // Never a $state: a Mapbox map must not become a deep proxy.
  let map: MapboxMap | null = null;
  let engine: MapboxModule | null = null;
  let cleanupReady: (() => void) | void;
  let phase = $state<MapPhase>('idle');
  let dark = $state(false);
  let width = $state(0);
  let height = $state(0);
  // The primitives inside read the live map through this (set before they render).
  setMapContext({
    get map() {
      return map!;
    },
    get gl() {
      return engine!;
    },
    get dark() {
      return dark;
    },
    get host() {
      return box;
    },
  });

  /** Where the map last was, so an outside change of `center` moves it once. */
  let shown: LatLng | null = null;

  const preview = $derived(
    start === 'interaction' && phase === 'idle' && publicToken(token)
      ? staticMapUrl({ token, center, zoom, width, height, dark })
      : null,
  );

  function failed() {
    phase = navigator.onLine === false ? 'offline' : 'failed';
  }

  function teardown() {
    cleanupReady?.();
    cleanupReady = undefined;
    map?.remove();
    map = null;
  }

  async function activate() {
    if (phase === 'loading' || phase === 'ready') return;
    const pk = publicToken(token);
    if (!pk) return void (phase = 'failed');
    if (navigator.onLine === false) return void (phase = 'offline');
    phase = 'loading';
    onActivate?.();
    try {
      const gl = await loadMapbox();
      if (phase !== 'loading') return;
      draw(gl, pk);
    } catch {
      teardown();
      failed();
    }
  }

  function draw(gl: MapboxModule, pk: string) {
    const at = untrack(() => center);
    const next = createMap(gl, {
      container: host,
      token: pk,
      style,
      center: at,
      zoom: untrack(() => zoom),
      dark,
      label,
      keyboard,
      scrollZoom,
      controls,
    });
    map = next;
    engine = gl;
    shown = at;
    if (description) next.getCanvas().setAttribute('aria-describedby', descriptionId);
    next.on('error', () => {
      // Before the first frame an error means no map; after it, a tile.
      if (phase === 'loading') {
        teardown();
        failed();
      }
    });
    next.once('load', () => {
      if (map !== next) return;
      phase = 'ready';
      cleanupReady = onReady?.(next, gl);
    });
  }

  function retry() {
    teardown();
    phase = 'idle';
    void activate();
  }

  onMount(() => {
    dark = pageIsDark();
    const retheme = new MutationObserver(() => {
      const next = pageIsDark();
      if (next === dark) return;
      dark = next;
      if (map) applyTheme(map, next);
    });
    retheme.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    let io: IntersectionObserver | null = null;
    if (start === 'visible') {
      if (typeof IntersectionObserver === 'undefined') void activate();
      else {
        io = new IntersectionObserver(
          (entries) => {
            if (!entries.some((e) => e.isIntersecting)) return;
            io?.disconnect();
            void activate();
          },
          { rootMargin: '200px' },
        );
        io.observe(box);
      }
    }
    return () => {
      io?.disconnect();
      retheme.disconnect();
      phase = 'idle';
      teardown();
    };
  });

  // A new centre or a closer zoom from outside (a pin, "Use my location"): move there.
  $effect(() => {
    const at = center;
    const z = zoom;
    untrack(() => {
      if (!map || phase !== 'ready') return;
      const same =
        shown && Math.abs(shown.lat - at.lat) < 1e-7 && Math.abs(shown.lng - at.lng) < 1e-7;
      if (same && map.getZoom() >= z) return;
      shown = at;
      moveMap(map, at, Math.max(map.getZoom(), z));
    });
  });
</script>

<div
  bind:this={box}
  bind:clientWidth={width}
  bind:clientHeight={height}
  class={cn('relative isolate overflow-hidden bg-muted', className)}
  data-map
  data-phase={phase}
>
  <!-- Mapbox makes its container `position: relative`: size it, don't inset it. -->
  <div bind:this={host} class="size-full"></div>
  {#if description}
    <p id={descriptionId} class="sr-only">{description}</p>
  {/if}
  {#if phase === 'idle' && start === 'interaction'}
    {#if preview}
      <img
        src={preview}
        alt={m.ui_map_preview({ label })}
        class="absolute inset-0 size-full object-cover"
      />
    {/if}
    <div class="absolute inset-x-0 bottom-0 z-10 flex justify-center p-3">
      <Button
        variant="secondary"
        class="gap-2 rounded-full shadow-sm"
        onclick={() => void activate()}
      >
        <Icon name="map" size={20} />
        {activateLabel ?? m.ui_map_show()}
      </Button>
    </div>
  {:else if phase === 'idle' || phase === 'loading'}
    <div class="absolute inset-0 z-10">
      <Skeleton class="size-full rounded-none" />
      <span class="sr-only" role="status">{m.ui_map_loading()}</span>
    </div>
  {:else if phase === 'failed' || phase === 'offline'}
    <div
      class="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 p-4 text-center"
      role="status"
    >
      <p class="text-sm text-muted-foreground">
        {phase === 'offline' ? m.ui_map_offline() : m.ui_map_unavailable()}
      </p>
      <Button variant="outline" size="sm" onclick={retry}>{m.common_retry()}</Button>
    </div>
  {/if}
  {#if children && phase === 'ready'}
    {@render children()}
  {/if}
  {#if overlay && phase !== 'failed' && phase !== 'offline'}
    {@render overlay(phase)}
  {/if}
</div>
