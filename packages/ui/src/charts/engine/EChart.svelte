<script lang="ts">
  import type { EChartsCoreOption, EChartsType } from 'echarts/core';
  import { onMount, untrack } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../../utils';
  import Skeleton from '../../skeleton/Skeleton.svelte';
  import { createTheme, signature, type ChartSize, type ChartTheme } from './theme';
  import { loadEngine, type PartLoader } from './chart-parts';

  /**
   * The one ECharts host every chart draws through (canvas renderer).
   *
   * - The engine is lazily imported chunks: the core (`./runtime`) plus the
   *   `parts` the option needs (`chartParts.cartesian`, `chartParts.radial`,
   *   …, see `./chart-parts.ts`), loaded in parallel and registered before
   *   `init`. Pages without a chart never download any of it, a page with a
   *   bar chart never downloads the pie or the map, and the page paints
   *   before they parse.
   * - `option` builds the option from the resolved token colours. It runs
   *   inside an effect, so whatever it reads (the caller's data) re-applies
   *   it with `setOption`; the chart is never re-created for new data.
   * - Token colours are re-read when `<html>` changes theme (`dark` class,
   *   `data-palette`), sizes follow a `ResizeObserver`. An `option` that
   *   takes a second argument gets the box size and is re-applied when the
   *   width changes (label fitting, VIZ-2); one that doesn't is never
   *   re-applied on resize.
   * - On the server (and in jsdom, which has no canvas) it renders only its
   *   sized box, so there is no layout shift when the canvas arrives.
   *
   * Always inside an `aria-hidden` wrapper: callers give every chart a text
   * equivalent and a keyboard read-out.
   */
  interface Props {
    /**
     * The series and components the option uses, as part loaders
     * (`[chartParts.cartesian]`). Read once, when the chart mounts.
     */
    parts: readonly PartLoader[];
    option: (theme: ChartTheme, size: ChartSize) => EChartsCoreOption;
    /** Sizing classes (`h-56 w-full`); the box keeps them before drawing. */
    class?: string;
    /** Show a skeleton until the first frame is drawn. */
    placeholder?: boolean;
    /**
     * A tap or click on a data item, with its `data` (`{ id }`). Visual
     * only (the chart is `aria-hidden`): whatever it does must also be
     * reachable from the page (a button, the table).
     */
    onItemClick?: (data: unknown) => void;
    /**
     * Other chart events by name (`timelinechanged`), bound once when the
     * chart mounts. Visual only, like `onItemClick`: the page keeps a real
     * control for whatever the event does.
     */
    events?: Readonly<Record<string, (params: unknown) => void>>;
  }

  let {
    parts,
    option,
    class: className,
    placeholder = true,
    onItemClick,
    events,
  }: Props = $props();

  let host: HTMLDivElement;
  // Never a $state: an ECharts instance must not become a deep proxy.
  let chart: EChartsType | null = null;
  let theme = $state.raw<ChartTheme | null>(null);
  let drawn = $state(false);
  // The box size, tracked only for size-aware options (see above).
  let size = $state<ChartSize>({ width: 0, height: 0 });
  const sized = untrack(() => option.length > 1);
  const measure = () => {
    const next = { width: Math.round(host.clientWidth), height: Math.round(host.clientHeight) };
    if (next.width !== size.width || next.height !== size.height) size = next;
  };
  // The engine chunk didn't load (offline before it was cached, a deploy in
  // between) or there is no canvas: say so instead of shimmering forever.
  let failed = $state(false);

  function canDraw(): boolean {
    try {
      return !!document.createElement('canvas').getContext('2d');
    } catch {
      return false;
    }
  }

  onMount(() => {
    if (!canDraw()) {
      failed = true;
      return;
    }
    let disposed = false;
    let frame = 0;
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        chart?.resize();
        if (sized) measure();
      });
    });
    // Re-read the tokens when the page's theme may have changed; re-apply
    // only if a colour (or the motion preference) actually differs.
    const refresh = () => {
      if (!chart) return;
      const next = createTheme(host);
      if (!theme || signature(next) !== signature(theme)) theme = next;
    };
    const retheme = new MutationObserver(refresh);
    const motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');

    // WCAG 1.4.13: Escape dismisses the hover tooltip.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') chart?.dispatchAction({ type: 'hideTip' });
    };

    void loadEngine(parts)
      .then((initChart) => {
        if (disposed) return;
        chart = initChart(host);
        chart.on('rendered', () => {
          if (!drawn) drawn = true;
        });
        chart.on('click', (p) => onItemClick?.((p as { data?: unknown }).data));
        for (const [name, handler] of Object.entries(events ?? {})) chart.on(name, handler);
        resize.observe(host);
        retheme.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['class', 'data-palette', 'style'],
        });
        motion?.addEventListener?.('change', refresh);
        document.addEventListener('keydown', onKey);
        if (sized) measure();
        theme = createTheme(host);
      })
      .catch(() => {
        if (!disposed) failed = true;
      });

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      retheme.disconnect();
      motion?.removeEventListener?.('change', refresh);
      document.removeEventListener('keydown', onKey);
      chart?.dispose();
      chart = null;
    };
  });

  // Apply (or re-apply) the option: tracks the theme and whatever `option`
  // reads. Series are replaced so a removed one doesn't linger.
  $effect(() => {
    const t = theme;
    if (!t) return;
    const box = sized ? size : { width: 0, height: 0 };
    const next = option(t, box);
    untrack(() => chart?.setOption(next, { replaceMerge: ['series'] }));
  });
</script>

<div
  class={cn('relative', className)}
  data-echart
  data-drawn={drawn || undefined}
  data-failed={failed || undefined}
>
  <div bind:this={host} class="absolute inset-0"></div>
  {#if failed}
    <p class="absolute inset-0 grid place-items-center text-xs text-muted-foreground">
      {m.ui_chart_unavailable()}
    </p>
  {:else if placeholder && !drawn}
    <Skeleton class="absolute inset-0" />
  {/if}
</div>
