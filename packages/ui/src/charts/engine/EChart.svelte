<script lang="ts">
  import type { EChartsCoreOption, EChartsType } from 'echarts/core';
  import { onMount, untrack } from 'svelte';
  import { cn } from '../../utils';
  import Skeleton from '../../skeleton/Skeleton.svelte';
  import { createTheme, signature, type ChartTheme } from './theme';

  /**
   * The one ECharts host every chart draws through (canvas renderer).
   *
   * - The engine is a lazily imported chunk (`./runtime`): pages without a
   *   chart never download it, and the page paints before it parses.
   * - `option` builds the option from the resolved token colours. It runs
   *   inside an effect, so whatever it reads (the caller's data) re-applies
   *   it with `setOption`; the chart is never re-created for new data.
   * - Token colours are re-read when `<html>` changes theme (`dark` class,
   *   `data-palette`), sizes follow a `ResizeObserver`.
   * - On the server (and in jsdom, which has no canvas) it renders only its
   *   sized box, so there is no layout shift when the canvas arrives.
   *
   * Always inside an `aria-hidden` wrapper: callers give every chart a text
   * equivalent and a keyboard read-out.
   */
  interface Props {
    option: (theme: ChartTheme) => EChartsCoreOption;
    /** Sizing classes (`h-56 w-full`); the box keeps them before drawing. */
    class?: string;
    /** Show a skeleton until the first frame is drawn. */
    placeholder?: boolean;
  }

  let { option, class: className, placeholder = true }: Props = $props();

  let host: HTMLDivElement;
  // Never a $state: an ECharts instance must not become a deep proxy.
  let chart: EChartsType | null = null;
  let theme = $state.raw<ChartTheme | null>(null);
  let drawn = $state(false);

  function canDraw(): boolean {
    try {
      return !!document.createElement('canvas').getContext('2d');
    } catch {
      return false;
    }
  }

  onMount(() => {
    if (!canDraw()) return;
    let disposed = false;
    let frame = 0;
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => chart?.resize());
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

    void import('./runtime').then(({ initChart }) => {
      if (disposed) return;
      chart = initChart(host);
      chart.on('rendered', () => {
        if (!drawn) drawn = true;
      });
      resize.observe(host);
      retheme.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'data-palette', 'style'],
      });
      motion?.addEventListener?.('change', refresh);
      theme = createTheme(host);
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      retheme.disconnect();
      motion?.removeEventListener?.('change', refresh);
      chart?.dispose();
      chart = null;
    };
  });

  // Apply (or re-apply) the option: tracks the theme and whatever `option`
  // reads. Series are replaced so a removed one doesn't linger.
  $effect(() => {
    const t = theme;
    if (!t) return;
    const next = option(t);
    untrack(() => chart?.setOption(next, { replaceMerge: ['series'] }));
  });
</script>

<div class={cn('relative', className)} data-echart data-drawn={drawn || undefined}>
  <div bind:this={host} class="absolute inset-0"></div>
  {#if placeholder && !drawn}
    <Skeleton class="absolute inset-0" />
  {/if}
</div>
