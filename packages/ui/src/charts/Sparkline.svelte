<script lang="ts">
  import {
    EvilBarChart,
    type ChartConfig,
  } from './evilcharts/charts/layerchart-bar-chart/index.js';
  import { chartToneVar, type ChartTone } from './tones';
  import { cn } from '../utils';

  /**
   * A 7-to-30-point micro bar series beside a figure (analytics-brief §5.2),
   * on the vendored EvilCharts SV bar chart: no axes, the last bar in the
   * full tone and the rest at 35 %. `aria-hidden`: the figure beside it
   * carries the meaning. One per figure strip, never one per figure.
   */
  interface Props {
    /** Server values, oldest first. */
    values: readonly number[];
    tone?: ChartTone;
    class?: string;
  }

  let { values, tone = 1, class: className }: Props = $props();

  const colour = $derived(chartToneVar(tone));
  const config = $derived<ChartConfig>({
    rest: {
      label: 'Earlier',
      colors: { light: [`color-mix(in oklab, ${colour} 35%, transparent)`] },
    },
    last: { label: 'Latest', colors: { light: [colour] } },
  });
  const rows = $derived(
    values.map((v, i) => ({
      i: String(i),
      rest: i === values.length - 1 ? 0 : v,
      last: i === values.length - 1 ? v : 0,
    })),
  );
</script>

<div aria-hidden="true" class={cn('h-8 w-28', className)} data-sparkline>
  {#if values.length > 1}
    <EvilBarChart
      {config}
      data={rows}
      stackType="stacked"
      xDataKey="i"
      barRadius={2}
      animationType="none"
      class="aspect-auto h-8 w-full"
      initialDimension={{ width: 112, height: 32 }}
      chartProps={{ padding: { top: 2, bottom: 0, left: 0, right: 0 } }}
    >
      <EvilBarChart.Bar dataKey="rest" />
      <EvilBarChart.Bar dataKey="last" />
    </EvilBarChart>
  {/if}
</div>
