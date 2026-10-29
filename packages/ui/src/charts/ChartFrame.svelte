<script lang="ts" module>
  /** One legend entry: a swatch in the series' tone, drawn as its mark. */
  export interface ChartLegendItem {
    key: string;
    label: string;
    /** A CSS colour (`var(--chart-2)`). */
    colour: string;
    mark?: 'swatch' | 'hatched' | 'line' | 'dashed' | 'dot' | 'outline';
  }

  /** A failed load, as `Section` takes it. */
  export interface ChartError {
    message: string;
    onRetry?: () => void;
    retrying?: boolean;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import ErrorState from '../error-state/ErrorState.svelte';

  /**
   * The frame every VIZ-2 chart draws in (charts-plan §4, archetypes §5):
   *
   * - **loading**: a skeleton the chart's own height, `aria-busy`, with
   *   "Loading {label}" said once;
   * - **error**: the page parts' `ErrorState` with Retry, in place of the
   *   chart (a partial error: the rest of the page renders);
   * - **empty**: one quiet sentence in the chart's box, between dashed
   *   rules (as `PageEmpty kind="filtered"`), never an empty grid;
   * - otherwise the chart (always `aria-hidden`), its legend, and the text
   *   equivalent: a visually hidden table (`table`), with `description`
   *   read as the figure's description.
   *
   * With `readout`, the chart is one tab stop: ←/→ (Home/End) step through
   * the points and the value is shown under the chart and announced (the
   * tooltip for keyboard users; nothing needs hover, archetypes §6).
   */
  interface Props {
    /** Accessible name ("Net sales by day, last 14 days"). */
    label: string;
    /** One sentence on what the chart shows, read after the name. */
    description?: string;
    /** Sizing of the chart box (`h-56`), kept by every state. */
    height?: string;
    loading?: boolean;
    error?: ChartError | null;
    /** No data to draw: the sentence is `emptyText`. */
    empty?: boolean;
    emptyText?: string;
    /** Points the keyboard read-out steps through (0 = no read-out). */
    count?: number;
    readout?: (index: number) => string;
    /**
     * A grid's row length (VIZ-5 heatmaps): ↑/↓ step a whole row, so the
     * read-out moves through the cells as the eye does. 0 = a list.
     */
    stride?: number;
    legend?: readonly ChartLegendItem[];
    /**
     * One visible line under the chart (and read in order): what the chart
     * left out and why ("Not drawn (no figure, or below zero): Refunds").
     */
    note?: string | null;
    /** Controls above the chart, outside the `aria-hidden` box (a drill-down's way back). */
    toolbar?: Snippet;
    /**
     * A colour scale over the chart (VIZ-5 heatmaps: the ramp with its
     * figures and the state swatches), sticky to the top of the page while
     * a tall grid scrolls past, outside the grid's own sideways scroll.
     */
    colourScale?: Snippet;
    /**
     * Beside the chart on a wide box, under it on a narrow one, outside the
     * `aria-hidden` box (VIZ-6: a map's ranked list, whose rows are buttons).
     */
    aside?: Snippet;
    chart: Snippet;
    table: Snippet;
    class?: string;
  }

  let {
    label,
    description,
    height = 'h-56',
    loading = false,
    error = null,
    empty = false,
    emptyText,
    count = 0,
    readout,
    stride = 0,
    legend = [],
    note = null,
    toolbar,
    colourScale,
    aside,
    chart,
    table,
    class: className,
  }: Props = $props();

  const uid = $props.id();
  const keyboard = $derived(!!readout && count > 0);

  let focused = $state(false);
  let at = $state<number | null>(null);
  const text = $derived(at === null || !readout ? '' : readout(at));

  /** The next point for a key, or null when the key isn't ours. */
  function step(key: string, i: number | null, last: number): number | null {
    if (key === 'Home') return 0;
    if (key === 'End') return last;
    if (stride > 0 && (key === 'ArrowDown' || key === 'ArrowUp')) {
      if (i === null) return 0;
      const next = i + (key === 'ArrowDown' ? stride : -stride);
      return next < 0 || next > last ? i : next;
    }
    if (key === 'ArrowRight') return i === null ? last : Math.min(last, i + 1);
    if (key === 'ArrowLeft') return i === null ? last : Math.max(0, i - 1);
    return null;
  }

  function onKeydown(e: KeyboardEvent) {
    const next = step(e.key, at, count - 1);
    if (next === null) return;
    e.preventDefault();
    at = next;
  }
</script>

{#snippet drawing()}
  {#if keyboard}
    <!-- Keyboard read-out: a focusable group handling arrow keys (the chart itself is aria-hidden). -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      role="group"
      tabindex="0"
      aria-label={m.ui_chart_keyboard_label({ label })}
      aria-describedby={description ? `${uid}-desc` : undefined}
      class="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      onkeydown={onKeydown}
      onfocus={() => (focused = true)}
      onblur={() => {
        focused = false;
        at = null;
      }}
    >
      <div aria-hidden="true">{@render chart()}</div>
    </div>
    <!-- Always mounted, so the first value is announced; hidden until focused. -->
    <p
      class={cn('min-h-5 text-xs text-foreground tabular-nums', !focused && 'sr-only')}
      aria-live="polite"
      data-chart-readout
    >
      {focused
        ? text || (stride > 0 ? m.ui_chart_keyboard_grid_hint() : m.ui_chart_keyboard_hint())
        : ''}
    </p>
  {:else}
    <div aria-hidden="true">{@render chart()}</div>
  {/if}
{/snippet}

<figure
  class={cn('flex min-w-0 flex-col gap-2', className)}
  aria-busy={loading || undefined}
  data-chart-frame
  data-state={loading ? 'loading' : error ? 'error' : empty ? 'empty' : 'ready'}
>
  {#if loading}
    <span class="sr-only">{m.ui_section_loading({ label })}</span>
    <Skeleton class={cn('w-full rounded-lg', height)} />
  {:else if error}
    <ErrorState
      level={4}
      title={m.ui_section_error_title({ label })}
      message={error.message}
      onRetry={error.onRetry}
      retrying={error.retrying ?? false}
      class={cn('items-start text-left', height)}
    />
  {:else if empty}
    <p
      role="status"
      class={cn(
        'grid place-items-center border-y border-dashed px-4 text-center text-sm text-pretty text-muted-foreground',
        height,
      )}
    >
      {emptyText ?? m.ui_chart_empty()}
    </p>
  {:else}
    {#if toolbar}{@render toolbar()}{/if}
    {#if colourScale}
      <div class="sticky top-0 z-10 bg-background py-1" data-chart-scale>
        {@render colourScale()}
      </div>
    {/if}
    {#if aside}
      <div class="@container">
        <div class="grid gap-4 @2xl:grid-cols-[minmax(0,1fr)_16rem]">
          <div class="flex min-w-0 flex-col gap-2">{@render drawing()}</div>
          {@render aside()}
        </div>
      </div>
    {:else}
      {@render drawing()}
    {/if}
    {#if legend.length > 1}
      <ul class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-hidden="true">
        {#each legend as item (item.key)}
          <li class="flex items-center gap-1.5">
            {#if item.mark === 'line' || item.mark === 'dashed'}
              <span
                class={cn(
                  'inline-block w-3 border-t-2 border-current',
                  item.mark === 'dashed' && 'border-dashed',
                )}
                style:color={item.colour}
              ></span>
            {:else}
              <span
                class={cn(
                  'inline-block size-2.5',
                  item.mark === 'dot' ? 'rounded-full' : 'rounded-[3px]',
                  item.mark === 'hatched'
                    ? 'border border-current hatch'
                    : item.mark === 'outline'
                      ? 'border-[1.5px] border-current'
                      : 'bg-current',
                )}
                style:color={item.colour}
              ></span>
            {/if}
            {item.label}
          </li>
        {/each}
      </ul>
    {/if}
    {#if note}<p class="text-xs text-pretty text-muted-foreground" data-chart-note>{note}</p>{/if}
    {#if description}<p id="{uid}-desc" class="sr-only">{description}</p>{/if}
    <figcaption class="sr-only">{@render table()}</figcaption>
  {/if}
</figure>
