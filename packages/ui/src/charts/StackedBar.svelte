<script lang="ts" module>
  import type { ChartTone } from './tones';

  export interface StackedSegment {
    id: string;
    label: string;
    /** Share basis (a server figure); drawn as `value / total` of the width. */
    value: number;
    /** Preformatted value for labels and the text equivalent ("₹6,420.00"). */
    display: string;
    tone: ChartTone;
    /** Pending data: drawn hatched and said "pending" in the text equivalent. */
    pending?: boolean;
  }
</script>

<script lang="ts">
  import { cn } from '../utils';
  import {
    EvilBarChart,
    type ChartConfig,
  } from './evilcharts/charts/layerchart-bar-chart/index.js';
  import { chartToneClass, chartToneVar } from './tones';

  /**
   * One full-width stacked bar (finance-brief §5.1, D13): the method mix, on
   * the vendored EvilCharts SV bar chart (horizontal, stacked to 100 %;
   * token colours, hatched pending segments), with the segment label under
   * every segment of 8 % or more and a text equivalent for assistive tech.
   * The shares are display geometry against the server's `total`.
   * No pies, no donuts.
   */
  interface Props {
    /** Accessible name ("Payments by method"). */
    label: string;
    segments: readonly StackedSegment[];
    /** The whole the shares are of (the server's total, never summed here). */
    total: number;
    height?: number;
    radius?: number;
    /** Show labels under segments of at least this share. */
    labelMin?: number;
    class?: string;
  }

  let {
    label,
    segments,
    total,
    height = 10,
    radius = 5,
    labelMin = 0.08,
    class: className,
  }: Props = $props();

  const toneClass = chartToneClass;

  /** Display geometry only: each segment's share and left edge, in percent. */
  const layout = $derived.by(() => {
    const shown = segments.filter((s) => s.value > 0);
    const out: Array<StackedSegment & { share: number; left: number }> = [];
    let left = 0;
    for (const s of shown) {
      const share = total > 0 ? Math.min(1, s.value / total) : 0;
      out.push({ ...s, share, left });
      left += share * 100;
    }
    return out;
  });
  const pct = (n: number) => `${Math.round(n * 100)}%`;

  // One category row; each segment is a series, stacked to the row's whole.
  const config = $derived<ChartConfig>(
    Object.fromEntries(
      layout.map((s) => [s.id, { label: s.label, colors: { light: [chartToneVar(s.tone)] } }]),
    ),
  );
  const rows = $derived([
    {
      row: label,
      ...Object.fromEntries(layout.map((s) => [s.id, s.share])),
    },
  ]);
</script>

<figure class={cn('flex flex-col gap-2', className)} aria-label={label}>
  <div aria-hidden="true" style:height={`${height}px`}>
    <EvilBarChart
      {config}
      data={rows}
      layout="horizontal"
      stackType="percent"
      xDataKey="row"
      barRadius={radius}
      animationType="left-to-right"
      class="aspect-auto h-full w-full"
      initialDimension={{ width: 640, height }}
      chartProps={{ padding: { top: 0, right: 0, bottom: 0, left: 0 } }}
    >
      {#each layout as s (s.id)}
        <EvilBarChart.Bar dataKey={s.id} variant={s.pending ? 'hatched' : 'default'} />
      {/each}
    </EvilBarChart>
  </div>
  <div class="relative h-9" aria-hidden="true">
    {#each layout as s (s.id)}
      {#if s.share >= labelMin}
        <span
          class="absolute top-0 flex min-w-0 flex-col pr-2 text-xs leading-4"
          style:left={`${s.left}%`}
          style:max-width={`${Math.max(s.share * 100, 12)}%`}
        >
          <span class="flex items-center gap-1 truncate text-muted-foreground">
            <span
              class={cn(
                'inline-block size-2 shrink-0 rounded-[2px] bg-current',
                toneClass(s.tone),
                s.pending && 'bg-transparent hatch',
              )}
            ></span>
            <span class="truncate">{s.label}{s.pending ? ' · pending' : ''}</span>
          </span>
          <span class="truncate font-medium text-foreground tabular-nums">{pct(s.share)}</span>
        </span>
      {/if}
    {/each}
  </div>
  <figcaption class="sr-only">
    <ul>
      {#each layout as s (s.id)}
        <li>{s.label}: {s.display}, {pct(s.share)}{s.pending ? ', pending' : ''}</li>
      {/each}
    </ul>
  </figcaption>
</figure>
