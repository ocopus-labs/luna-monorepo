<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import EChart from './EChart.svelte';
  import { chartParts } from './chart-parts';
  import {
    categoryAxis,
    gridBase,
    motion,
    tooltipBase,
    tooltipHtml,
    valueAxis,
    type ChartTheme,
  } from './theme';
  import { gapBorder, itemTooltip, labelBase, markLineStyle, toneFill } from './theme-kit';
  import { chartToneVar } from '../tones';

  /**
   * VIZ-1: the public `EChart` host with lazily loaded parts. Each story
   * names the parts its option uses; Vite gives every part its own chunk.
   * These are engine demos for the bespoke-option escape hatch, not the
   * catalog components (VIZ-2 onwards).
   */
  const { Story } = defineMeta({ title: 'Charts/EChart engine', tags: ['autodocs'] });

  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const SALES = [32, 41, 38, 45, 58, 72, 66];

  // Bars with a dashed target line: cartesian + markers.
  function target(t: ChartTheme) {
    const c = t.color(chartToneVar(1));
    return {
      ...motion(t, DAYS.length),
      textStyle: { fontFamily: t.font },
      grid: gridBase(24),
      xAxis: categoryAxis(t, DAYS),
      yAxis: valueAxis(t, (v) => `₹${v}k`),
      tooltip: {
        ...tooltipBase(t),
        formatter: (items: unknown) => {
          const i = (items as { dataIndex: number }[])[0]?.dataIndex ?? -1;
          return tooltipHtml(DAYS[i] ?? '', [
            { label: 'Net sales', value: `₹${SALES[i] ?? 0},000`, swatch: c },
          ]);
        },
      },
      series: [
        {
          type: 'bar',
          data: SALES,
          barCategoryGap: '20%',
          itemStyle: { color: c, borderRadius: 4 },
          emphasis: { disabled: true },
          markLine: { ...markLineStyle(t, 'Target ₹50k'), data: [{ yAxis: 50 }] },
        },
      ],
    };
  }

  const MIX = [
    { name: 'UPI', value: 46, tone: 1 as const },
    { name: 'Card', value: 28, tone: 2 as const },
    { name: 'Cash', value: 19, tone: 3 as const },
    { name: 'Other', value: 7, tone: 'muted' as const },
  ];

  // A donut: the radial part, 1 px page-colour gaps, "Other" in muted (hatching
  // stays for "not yet", archetypes §1).
  function donut(t: ChartTheme) {
    return {
      ...(t.motion ? {} : { animation: false }),
      textStyle: { fontFamily: t.font },
      tooltip: {
        ...itemTooltip(t),
        formatter: (p: unknown) => {
          const d = p as { name: string; value: number; dataIndex: number };
          const tone = MIX[d.dataIndex]?.tone ?? 1;
          return tooltipHtml('Payment mix', [
            { label: d.name, value: `${d.value}%`, swatch: t.color(toneFill(tone)) },
          ]);
        },
      },
      series: [
        {
          type: 'pie',
          radius: ['58%', '86%'],
          padAngle: 0,
          label: { show: false },
          itemStyle: { ...gapBorder(t, 2), borderRadius: 3 },
          emphasis: { scale: false },
          data: MIX.map((d) => {
            const c = t.color(toneFill(d.tone));
            return {
              name: d.name,
              value: d.value,
              itemStyle: { color: d.tone === 'muted' ? t.alpha(c, 0.35) : c },
            };
          }),
        },
        {
          type: 'pie',
          radius: [0, 0],
          silent: true,
          label: {
            show: true,
            position: 'center',
            formatter: '{a|₹48,250}\n{b|Net sales}',
            rich: {
              a: { ...labelBase(t), color: t.foreground, fontSize: 18, fontWeight: 600 },
              b: { ...labelBase(t), lineHeight: 18 },
            },
          },
          data: [{ value: 1, itemStyle: { color: 'transparent' } }],
        },
      ],
    };
  }
</script>

<Story name="Bars with a target line (cartesian + markers)">
  {#snippet template()}
    <div aria-hidden="true" class="max-w-2xl">
      <EChart
        parts={[chartParts.cartesian, chartParts.markers]}
        option={target}
        class="h-56 w-full"
      />
    </div>
  {/snippet}
</Story>

<Story name="Donut (radial)">
  {#snippet template()}
    <div aria-hidden="true" class="max-w-xs">
      <EChart parts={[chartParts.radial]} option={donut} class="size-56" />
    </div>
  {/snippet}
</Story>

<Story name="A part that fails to load">
  {#snippet template()}
    <div aria-hidden="true" class="max-w-2xl">
      <EChart
        parts={[() => Promise.reject(new Error('offline'))]}
        option={target}
        class="h-56 w-full"
      />
    </div>
  {/snippet}
</Story>
