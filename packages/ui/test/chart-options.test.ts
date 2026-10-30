import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { chartParts } from '../src/charts/engine/chart-parts';
import {
  ariaDecal,
  dataZoomSlider,
  diverging,
  gapBorder,
  itemTooltip,
  legendBase,
  markLineStyle,
  polarAxes,
  sequential,
  toneText,
  visualMapBase,
} from '../src/charts/engine/theme-kit';
import { barOption, type BarDatum, type BarSeries } from '../src/charts/options/bar';
import { comparisonOption, type ComparisonDatum } from '../src/charts/options/comparison';
import { trendOption, type TrendDatum } from '../src/charts/options/trend';
import { fakeTheme, type FakeFill } from './fixtures/chart-theme';

/**
 * charts-plan §3: the option builders are pure data, so the chart's look is
 * asserted here without a canvas; the pixels are pinned by the visual
 * baselines (test/visual). And the engine split: the core registers no
 * series, every part is a lazy loader with an idempotent `register()`.
 */

const CHARTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'charts');
const t = fakeTheme();
const lime = t.color('var(--chart-1)');

type AnyOption = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const tip = (o: AnyOption, i: number) => o.tooltip.formatter([{ dataIndex: i }]) as string;

describe('engine parts (charts-plan §3)', () => {
  it('the core registers the renderer, grid, tooltip, axis pointer and aria, and no series', () => {
    const src = readFileSync(join(CHARTS, 'engine', 'runtime.ts'), 'utf8');
    const core = /const CORE = \[([^\]]+)\]/.exec(src)?.[1] ?? '';
    expect(
      core
        .split(',')
        .map((s) => s.trim())
        .sort(),
    ).toEqual([
      'AriaComponent',
      'AxisPointerComponent',
      'CanvasRenderer',
      'GridComponent',
      'TooltipComponent',
    ]);
    expect(src).toContain('use(CORE);');
    expect(src.match(/^\s+use\(/gm)).toHaveLength(1);
  });

  it('every file under parts/ has a loader, and every loader registers idempotently', async () => {
    const files = readdirSync(join(CHARTS, 'engine', 'parts'))
      .filter((f) => f.endsWith('.ts') && f !== 'register-once.ts')
      .map((f) => f.replace(/\.ts$/, ''))
      .sort();
    expect(Object.keys(chartParts).sort()).toEqual(files);
    for (const load of Object.values(chartParts)) {
      const part = await load();
      expect(typeof part.register).toBe('function');
      part.register();
      part.register();
    }
  });

  it('each flow chart loads only its own part (VIZ-7 split of `flow`)', () => {
    const own = {
      'SankeyChart.svelte': 'sankey',
      'NetworkGraph.svelte': 'graph',
      'ChordChart.svelte': 'chord',
      'StreamChart.svelte': 'stream',
    };
    for (const [file, part] of Object.entries(own)) {
      const src = readFileSync(join(CHARTS, file), 'utf8');
      expect(src, file).toContain(`const parts = [chartParts.${part}];`);
    }
    expect(Object.keys(chartParts)).not.toContain('flow');
  });

  it('the charts that shipped before VIZ-1 draw with the cartesian part only', () => {
    for (const file of ['ComparisonBars.svelte', 'TrendChart.svelte']) {
      const src = readFileSync(join(CHARTS, file), 'utf8');
      expect(src, file).toContain('const PARTS = [chartParts.cartesian];');
      expect(src, file).toContain('<EChart parts={PARTS}');
    }
    // BarChart (VIZ-2) adds markers / zoom only when its props ask for them.
    const bar = readFileSync(join(CHARTS, 'BarChart.svelte'), 'utf8');
    expect(bar).toContain("partsFor(['cartesian'], { markers: barNeedsMarkers({ marks }), zoom })");
  });
});

describe('barOption', () => {
  const series: BarSeries[] = [
    { key: 'settled', label: 'Settled', tone: 1 },
    { key: 'pending', label: 'Pending', tone: 1, pending: true },
  ];
  const data: BarDatum[] = [
    {
      id: 'a',
      label: 'Sep',
      longLabel: 'September <2026>',
      values: { settled: 4, pending: 1 },
      display: { settled: '₹4.00', pending: '₹1.00' },
    },
    { id: 'b', label: 'Oct', values: { settled: 6 }, display: { settled: '₹6.00' } },
  ];

  it('draws one rounded bar series per series, pending hatched in its own tone', () => {
    const o: AnyOption = barOption(t, { data, series });
    expect(o.xAxis.data).toEqual(['Sep', 'Oct']);
    expect(o.series).toHaveLength(2);
    expect(o.series[0]).toMatchObject({
      type: 'bar',
      name: 'Settled',
      data: [4, 6],
      itemStyle: { color: lime, borderRadius: 4 },
    });
    expect(o.series[1].data).toEqual([1, 0]);
    expect((o.series[1].itemStyle.color as FakeFill).kind).toBe('hatch');
    expect((o.series[1].itemStyle.color as FakeFill).colour).toBe(lime);
    expect(o.series[0].stack).toBeUndefined();
  });

  it('stacked segments share a stack and sit apart by a page-colour hairline', () => {
    const o: AnyOption = barOption(t, { data, series, stacked: true });
    expect(o.series[0]).toMatchObject({
      stack: 'all',
      itemStyle: { borderColor: t.background, borderWidth: 1.5 },
    });
  });

  it("the tooltip states the caller's preformatted values, escaped", () => {
    const html = tip(barOption(t, { data, series }), 0);
    expect(html).toContain('September &lt;2026&gt;');
    expect(html).toContain('₹4.00');
    expect(html).toContain('hatch');
    expect(tip(barOption(t, { data, series }), 9)).toBe('');
  });

  it('animates in 400 ms, and not at all under reduced motion', () => {
    expect(barOption(t, { data, series })).toMatchObject({
      animation: true,
      animationDuration: 400,
    });
    expect(barOption(fakeTheme({ motion: false }), { data, series })).toMatchObject({
      animation: false,
    });
  });
});

describe('comparisonOption', () => {
  const data: ComparisonDatum[] = [
    { id: 'h13', label: '13:00', value: 22, ghost: 25, display: { value: '22', ghost: '25' } },
    {
      id: 'h14',
      label: '14:00',
      value: 11,
      ghost: 19,
      display: { value: '11', ghost: '19' },
      pending: true,
    },
  ];

  it('draws the ghost first, hatched, then the value; the open bar hatched with a solid edge', () => {
    const o: AnyOption = comparisonOption(t, { data, valueLabel: 'Today', ghostLabel: 'Last Sat' });
    expect(o.series.map((s: AnyOption) => s.name)).toEqual(['Last Sat', 'Today']);
    expect((o.series[0].itemStyle.color as FakeFill).kind).toBe('hatch');
    expect(o.series[1].data[0]).toBe(22);
    expect(o.series[1].data[1]).toMatchObject({
      value: 11,
      itemStyle: { borderColor: lime, borderWidth: 1 },
    });
    expect((o.series[1].data[1].itemStyle.color as FakeFill).options).toEqual({
      base: 0.45,
      period: 4,
    });
  });

  it('says the open bucket is "so far"', () => {
    const o: AnyOption = comparisonOption(t, { data, valueLabel: 'Today', ghostLabel: 'Last Sat' });
    expect(tip(o, 1)).toMatch(/11.*so far|so far.*11/);
    expect(tip(o, 0)).not.toMatch(/so far/);
  });
});

describe('trendOption', () => {
  const data: TrendDatum[] = [
    { id: '1', label: '1 Oct', value: 10, ghost: 8, display: { value: '10', ghost: '8' } },
    { id: '2', label: '2 Oct', value: 12, ghost: 9, display: { value: '12', ghost: '9' } },
    { id: '3', label: '3 Oct', value: 5, ghost: 11, display: { value: '5', ghost: '11' } },
  ];

  it('one smooth line with a fading area when there is no ghost or tail', () => {
    const o: AnyOption = trendOption(t, { data, valueLabel: 'Sales' });
    expect(o.series).toHaveLength(1);
    expect(o.series[0]).toMatchObject({
      type: 'line',
      smooth: 0.3,
      showSymbol: false,
      data: [10, 12, 5],
    });
    expect(o.series[0].areaStyle.color.colorStops[0].color).toBe(t.alpha(lime, 0.1));
    expect(o.xAxis.boundaryGap).toBe(false);
  });

  it('the ghost is the same tone, dashed and hatched, under the line', () => {
    const o: AnyOption = trendOption(t, { data, valueLabel: 'Sales', ghostLabel: 'Last week' });
    expect(o.series.map((s: AnyOption) => s.z)).toEqual([1, 3]);
    expect(o.series[0]).toMatchObject({
      name: 'Last week',
      data: [8, 9, 11],
      lineStyle: { color: lime, type: [4, 4] },
    });
    expect((o.series[0].areaStyle.color as FakeFill).kind).toBe('hatch');
  });

  it('the open tail: the last point leaves the line for a dashed, dotted segment', () => {
    const o: AnyOption = trendOption(t, { data, valueLabel: 'Sales', pendingTail: true });
    expect(o.series).toHaveLength(2);
    expect(o.series[0].data).toEqual([10, 12, null]);
    expect(o.series[1]).toMatchObject({ data: [null, 12, 5], lineStyle: { type: [4, 3] }, z: 2 });
    expect((o.series[1].areaStyle.color as FakeFill).kind).toBe('dots');
    expect(tip(o, 2)).toMatch(/so far/);
    // One point can't have an open tail.
    expect(
      trendOption(t, { data: data.slice(0, 1), valueLabel: 'Sales', pendingTail: true }).series,
    ).toHaveLength(1);
  });
});

describe('theme kit (charts-plan §3, archetypes §1)', () => {
  it('lime and warning text use their ink tokens; other tones read as they are', () => {
    expect(toneText('primary')).toBe('var(--primary-ink)');
    expect(toneText('warning')).toBe('var(--warning-ink)');
    expect(toneText(2)).toBe('var(--chart-2)');
  });

  it('a sequential ramp is one tone at rising alpha, never a rainbow', () => {
    const ramp = sequential(t, 1, 5);
    expect(ramp).toHaveLength(5);
    expect(new Set(ramp.map((c) => c.replace(/,[\d.]+\)$/, ')'))).size).toBe(1);
    const alphas = ramp.map((c) => Number(/,([\d.]+)\)$/.exec(c)?.[1]));
    expect(alphas).toEqual([...alphas].sort((a, b) => a - b));
    expect(alphas.at(-1)).toBe(1);
  });

  it('a diverging ramp runs destructive → faint neutral → the positive tone', () => {
    const ramp = diverging(t, { steps: 3 });
    expect(ramp).toHaveLength(7);
    expect(ramp[0]).toBe(t.color('var(--destructive)'));
    expect(ramp[3]).toBe(t.alpha(t.muted, 0.12));
    expect(ramp[6]).toBe(lime);
  });

  it('item tooltips are the same card shell with an item trigger', () => {
    expect(itemTooltip(t)).toMatchObject({
      trigger: 'item',
      backgroundColor: 'transparent',
      enterable: true,
    });
  });

  it('legends are small square swatches in muted xs text', () => {
    expect(legendBase(t)).toMatchObject({
      itemWidth: 10,
      itemHeight: 10,
      textStyle: { color: t.muted, fontSize: 12 },
    });
  });

  it('shapes are separated by a page-colour gap, not a border', () => {
    expect(gapBorder(t)).toEqual({ borderColor: t.background, borderWidth: 1 });
  });

  it('a target line is dashed, muted, silent, with an optional pill label', () => {
    expect(markLineStyle(t)).toMatchObject({
      silent: true,
      symbol: 'none',
      lineStyle: { type: [4, 4], color: t.muted },
      label: { show: false },
    });
    expect(markLineStyle(t, 'Target ₹50k').label).toMatchObject({
      show: true,
      formatter: 'Target ₹50k',
      borderRadius: 999,
    });
  });

  it('polar axes, zoom, visual map and decals stay in tokens', () => {
    const polar = polarAxes(t);
    expect(polar.angleAxis.axisLine.show).toBe(false);
    expect(polar.radiusAxis.splitLine.lineStyle.type).toEqual([3, 3]);
    const [inside, slider] = dataZoomSlider(t);
    expect(inside?.type).toBe('inside');
    expect(slider).toMatchObject({ type: 'slider', height: 16, fillerColor: t.alpha(lime, 0.15) });
    expect(visualMapBase(t, ['a', 'b'], 0, 9)).toMatchObject({
      show: false,
      min: 0,
      max: 9,
      inRange: { color: ['a', 'b'] },
    });
    expect(ariaDecal(t).decal.decals.every((d) => d.color === t.alpha(t.foreground, 0.28))).toBe(
      true,
    );
  });
});
