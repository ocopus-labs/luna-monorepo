<script lang="ts">
  import type { Marker } from 'mapbox-gl';
  import { cn } from '../utils';
  import { getMapContext, type MapTone } from './context';
  import type { LatLng } from './config';
  import { PIN_CLASSES } from './markers';

  /**
   * A point on the map (MAP-2): a dot in a token colour, or our pin. With
   * `onclick` it is a real button with an accessible name (44 px target),
   * otherwise decorative and `label` joins the map's text equivalent.
   */
  interface Props {
    at: LatLng;
    /** What the marker is ("Outlet", "Rider"): its name, or its line in the text equivalent. */
    label: string;
    tone?: MapTone;
    /** `pin`: our teardrop (anchored at its tip); `dot`: a round marker. */
    shape?: 'pin' | 'dot';
    onclick?: () => void;
    /** A dot with a soft ring that pings (a live position); still with reduced motion. */
    pulse?: boolean;
  }

  let { at, label, tone = 'primary', shape = 'dot', onclick, pulse = false }: Props = $props();

  const ctx = getMapContext();
  let el = $state<HTMLElement | null>(null);
  let marker: Marker | null = null;

  const TONE_RING: Record<MapTone, string> = {
    primary: 'bg-primary/30',
    success: 'bg-success/30',
    warning: 'bg-warning/30',
    destructive: 'bg-destructive/30',
    info: 'bg-info/30',
    foreground: 'bg-foreground/30',
    'muted-foreground': 'bg-muted-foreground/30',
    background: 'bg-background/30',
  };

  const TONE_BG: Record<MapTone, string> = {
    primary: 'bg-primary',
    success: 'bg-success',
    warning: 'bg-warning',
    destructive: 'bg-destructive',
    info: 'bg-info',
    foreground: 'bg-foreground',
    'muted-foreground': 'bg-muted-foreground',
    background: 'bg-background',
  };

  $effect(() => {
    if (!el) return;
    const next = new ctx.gl.Marker({ element: el, anchor: shape === 'pin' ? 'bottom' : 'center' });
    next.setLngLat([at.lng, at.lat]).addTo(ctx.map);
    marker = next;
    return () => {
      next.remove();
      marker = null;
    };
  });

  $effect(() => {
    marker?.setLngLat([at.lng, at.lat]);
  });
</script>

<!-- Mapbox moves this element into its marker layer. -->
<div class="contents">
  {#snippet face()}
    {#if shape === 'pin'}
      <span class={PIN_CLASSES.root}>
        <span class={cn(PIN_CLASSES.head, TONE_BG[tone])}></span>
        <span class={PIN_CLASSES.dot}></span>
      </span>
    {:else if pulse}
      <span class="relative flex size-7 items-center justify-center">
        <span class={cn('absolute inset-0 rounded-full motion-safe:animate-ping', TONE_RING[tone])}></span>
        <span
          class={cn('relative block size-4 rounded-full border-[3px] border-background shadow-md', TONE_BG[tone])}
        ></span>
      </span>
    {:else}
      <span
        class={cn(
          'block size-4 rounded-full border-[3px] border-background shadow-md',
          TONE_BG[tone],
        )}
      ></span>
    {/if}
  {/snippet}
  {#if onclick}
    <button
      bind:this={el}
      type="button"
      aria-label={label}
      title={label}
      class="flex size-11 cursor-pointer items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      {onclick}
    >
      {@render face()}
    </button>
  {:else}
    <span bind:this={el} aria-hidden="true" class="pointer-events-none">{@render face()}</span>
    <span class="sr-only">{label}</span>
  {/if}
</div>
