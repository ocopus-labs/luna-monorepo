import { describe, expect, it } from 'vitest';
import { chartParts, partsFor } from '../src/charts/engine/chart-parts';
import { barOption, type BarDatum, type BarSeries } from '../src/charts/options/bar';
import { markLines, touchTooltip, zoomOption } from '../src/charts/options/cartesian';
import type { SeriesDatum, ChartSeries } from '../src/charts/options/cartesian';
import { comboOption } from '../src/charts/options/combo';
import { comparisonOption } from '../src/charts/options/comparison';
import { lineNeedsMarkers, lineOption, percentShares } from '../src/charts/options/line';
import { rangeHasMid, rangeOption, type RangeDatum } from '../src/charts/options/range';
import { scaleAxis, scaleTick } from '../src/charts/options/scale';
import {
  bubbleSize,
  LARGE_SCATTER,
  scatterOption,
  type ScatterPoint,
} from '../src/charts/options/scatter';
import {
  waterfallBars,
  waterfallOption,
  type WaterfallStep,
} from '../src/charts/options/waterfall';
import { fakeTheme, type FakeFill } from './fixtures/chart-theme';

/**
 * VIZ-2 (charts-plan §4/§6): the cartesian option builders, asserted as
 * data with the DOM-free theme. The pixels are pinned by the visual
 * baselines (test/visual, *Charts/Cartesian*).
 */

type AnyOption = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const t = fakeTheme();
const lime = t.color('var(--chart-1)');
const blue = t.color('var(--chart-2)');
const red = t.color('var(--destructive)');
const tip = (o: AnyOption, i: number) => o.tooltip.formatter([{ dataIndex: i }]) as string;
const kind = (fill: unknown) => (fill as FakeFill).kind;

const SERIES: ChartSeries[] = [
  { key: 'dine', label: 'Dine-in', tone: 1 },
  { key: 'online', label: 'Online', tone: 2 },
];
const DAYS: SeriesDatum[] = [
  {
    id: 'd1',
    label: '1 Oct',
    values: { dine: 30, online: 10 },
    display: { dine: '₹30', online: '₹10' },
  },
  {
    id: 'd2',
    label: '2 Oct',
    values: { dine: 20, online: 20 },
    display: { dine: '₹20', online: '₹20' },
  },
  {
    id: 'd3',
    label: '3 Oct',
    values: { dine: 25, online: 15 },
    display: { dine: '₹25', online: '₹15' },
    forecast: true,
  },
];

describe('scales (per-currency money, integer counts)', () => {
  it('money ticks are in the outlet currency: whole below one lakh, compact from ₹1L', () => {
    const inr = scaleTick({ kind: 'money', currency: 'INR' });
    expect(inr(98_450)).toBe('₹98,450');
    expect(inr(1_50_000)).toBe('₹1.5L');
    expect(inr(3_40_00_000)).toBe('₹3.4Cr');
    expect(inr(-2_00_000)).toBe('−₹2L');
    const aed = scaleTick({ kind: 'money', currency: 'AED' });
    expect(aed(1_50_000)).toMatch(/^AED\s150K$/);
    expect(aed(98_000)).toMatch(/^AED\s98,000$/);
    expect(scaleTick({ kind: 'money', currency: 'USD' })(2_500_000)).toBe('$2.5M');
  });

  it('a count axis has whole ticks (minInterval 1), so tiny counts never repeat "1, 1, 0"', () => {
    const axis: AnyOption = scaleAxis(t, { kind: 'count' });
    expect(axis.minInterval).toBe(1);
    expect(axis.axisLabel.formatter(1200)).toBe('1,200');
    expect((scaleAxis(t, { kind: 'money', currency: 'INR' }) as AnyOption).minInterval).toBe(
      undefined,
    );
  });

  it('formatTick wins over the scale labels; a count scale keeps whole ticks', () => {
    const axis: AnyOption = scaleAxis(t, { kind: 'count' }, (v) => `${v} orders`);
    expect(axis.axisLabel.formatter(3)).toBe('3 orders');
    expect(axis.minInterval).toBe(1);
  });

  it('percent ticks, at least 0–100', () => {
    const axis: AnyOption = scaleAxis(t, { kind: 'percent' });
    expect(axis.axisLabel.formatter(40)).toBe('40%');
    expect(axis.max({ max: 60 })).toBe(100);
  });

  it('the store dashboard hour chart: a count scale on ComparisonBars', () => {
    const o: AnyOption = comparisonOption(t, {
      data: [{ id: 'h', label: '9', value: 1, ghost: 0, display: { value: '1', ghost: '0' } }],
      valueLabel: 'Today',
      ghostLabel: 'Last Sat',
      scale: { kind: 'count' },
    });
    expect(o.yAxis.minInterval).toBe(1);
  });
});

describe('parts per component (pay only for what you draw)', () => {
  it('the base family alone unless marks or zoom are on', () => {
    expect(partsFor(['cartesian'])).toEqual([chartParts.cartesian]);
    expect(partsFor(['cartesian'], { markers: true, zoom: true })).toEqual([
      chartParts.cartesian,
      chartParts.markers,
      chartParts.zoom,
    ]);
    expect(partsFor(['scatter'], { markers: false })).toEqual([chartParts.scatter]);
  });

  it('a stacked forecast band needs markers; an unstacked forecast does not', () => {
    expect(lineNeedsMarkers({ data: DAYS, area: 'none' })).toBe(false);
    expect(lineNeedsMarkers({ data: DAYS, area: 'stacked' })).toBe(true);
    expect(lineNeedsMarkers({ data: DAYS, marks: [{ id: 'a', value: 1, label: 'x' }] })).toBe(true);
  });
});

describe('shared pieces', () => {
  it('tablet touch: a tap shows the tooltip, confined to the chart', () => {
    expect(touchTooltip(t)).toMatchObject({ triggerOn: 'mousemove|click', confine: true });
  });

  it('mark lines are dashed, silent and labelled with the caller text', () => {
    const o: AnyOption = markLines(t, [{ id: 't', value: 50, label: 'Target ₹50,000' }]);
    expect(o.markLine).toMatchObject({ silent: true, lineStyle: { type: [4, 4] } });
    expect(o.markLine.data[0]).toMatchObject({ yAxis: 50, name: 'Target ₹50,000' });
    expect(o.markLine.data[0].label.formatter).toBe('Target ₹50,000');
    expect(markLines(t, [])).toEqual({});
    const x: AnyOption = markLines(t, [{ id: 'x', value: 3, label: 'Avg', axis: 'x' }]);
    expect(x.markLine.data[0].xAxis).toBe(3);
  });

  it('zoom does not trap the page scroll: wheel only with Ctrl, plus the slim slider', () => {
    const o: AnyOption = zoomOption(t, true);
    expect(o.dataZoom[0]).toMatchObject({
      type: 'inside',
      zoomOnMouseWheel: 'ctrl',
      preventDefaultMouseMove: false,
    });
    expect(o.dataZoom[1]).toMatchObject({ type: 'slider', height: 16 });
    expect(zoomOption(t, false)).toEqual({});
  });
});

describe('lineOption (LineChart / AreaChart)', () => {
  it('one smooth line per series; the forecast leaves the line for a dashed copy', () => {
    const o: AnyOption = lineOption(t, { data: DAYS, series: SERIES });
    expect(o.series).toHaveLength(4);
    const [real, ahead] = o.series;
    expect(real).toMatchObject({ type: 'line', smooth: 0.3, data: [30, 20, null] });
    expect(ahead).toMatchObject({ data: [null, 20, 25], lineStyle: { type: [4, 3] } });
    expect(ahead.areaStyle).toBeUndefined();
    expect(o.xAxis.boundaryGap).toBe(false);
  });

  it('a filled forecast is hatched ("not yet")', () => {
    const o: AnyOption = lineOption(t, { data: DAYS, series: SERIES, area: 'overlap' });
    expect(kind(o.series[1].areaStyle.color)).toBe('hatch');
    expect(o.series[0].areaStyle.color.colorStops[0].color).toBe(t.alpha(lime, 0.1));
  });

  it('stacked areas share a stack and mark the forecast with a hatched band', () => {
    const o: AnyOption = lineOption(t, {
      data: DAYS,
      series: SERIES,
      area: 'stacked',
      forecastLabel: 'Forecast',
    });
    expect(o.series).toHaveLength(2);
    expect(o.series.every((s: AnyOption) => s.stack === 'all')).toBe(true);
    expect(o.series[0].markArea.data[0][0]).toMatchObject({ xAxis: '3 Oct', name: 'Forecast' });
    expect(kind(o.series[0].markArea.itemStyle.color)).toBe('hatch');
  });

  it('100 % stacking: shares of each row, a percent axis, the share in the tooltip', () => {
    const o: AnyOption = lineOption(t, { data: DAYS, series: SERIES, area: 'percent' });
    expect(o.series[0].data).toEqual([75, 50, 62.5]);
    expect(o.series[1].data).toEqual([25, 50, 37.5]);
    expect(o.yAxis.axisLabel.formatter(50)).toBe('50%');
    expect(tip(o, 0)).toContain('₹30 · 75%');
  });

  it('percentShares: an all-zero row is 0 %, a missing value stays a gap', () => {
    const rows = percentShares(
      [
        { id: 'a', label: 'a', title: 'a', values: { x: 0, y: 0 }, display: {} },
        { id: 'b', label: 'b', title: 'b', values: { x: null, y: 4 }, display: {} },
      ],
      ['x', 'y'],
    );
    expect(rows[0]?.values).toEqual({ x: 0, y: 0 });
    expect(rows[1]?.values).toEqual({ x: null, y: 100 });
  });

  it('step and straight curves; one point shows its dot; marks; zoom room', () => {
    const step: AnyOption = lineOption(t, {
      data: DAYS.slice(0, 1),
      series: SERIES,
      curve: 'step',
    });
    expect(step.series[0]).toMatchObject({ step: 'middle', showSymbol: true });
    const flat: AnyOption = lineOption(t, {
      data: DAYS.slice(0, 2),
      series: SERIES,
      curve: 'linear',
      marks: [{ id: 'avg', value: 25, label: 'Average ₹25' }],
      zoom: true,
    });
    expect(flat.series[0]).toMatchObject({ smooth: false, showSymbol: false });
    expect(flat.series[0].markLine.data[0].yAxis).toBe(25);
    expect(flat.series[1].markLine).toBeUndefined();
    expect(flat.grid.bottom).toBe(28);
    expect(flat.dataZoom).toHaveLength(2);
  });

  it('a pending series is dashed and hatched; the tooltip uses the caller strings', () => {
    const o: AnyOption = lineOption(t, {
      data: DAYS.slice(0, 2),
      series: [SERIES[0]!, { ...SERIES[1]!, pending: true }],
      area: 'overlap',
    });
    expect(o.series[1].lineStyle.type).toEqual([4, 4]);
    expect(kind(o.series[1].areaStyle.color)).toBe('hatch');
    expect(tip(o, 1)).toContain('₹20');
    expect(tip(o, 7)).toBe('');
  });

  it('samples very long series (lttb)', () => {
    const long = Array.from({ length: 600 }, (_, i) => ({
      id: String(i),
      label: String(i),
      values: { dine: i },
      display: { dine: String(i) },
    }));
    const o: AnyOption = lineOption(t, { data: long, series: [SERIES[0]!] });
    expect(o.series[0].sampling).toBe('lttb');
  });
});

describe('barOption VIZ-2 variants', () => {
  const series: BarSeries[] = [{ key: 'v', label: 'Variance', tone: 2 }];
  const data: BarDatum[] = [
    { id: 'a', label: 'Rice', values: { v: 12 }, display: { v: '+12 kg' } },
    { id: 'b', label: 'Oil', values: { v: -5 }, display: { v: '−5 kg' } },
    { id: 'c', label: 'Flour', values: { v: 3 }, display: { v: '+3 kg' }, forecast: true },
  ];

  it('the plain chart keeps plain number data (no per-bar styling)', () => {
    const o: AnyOption = barOption(t, { data: data.slice(0, 2), series });
    expect(o.series[0].data).toEqual([12, -5]);
  });

  it('diverging: below-zero bars in destructive, rounded at their far end; forecast hatched', () => {
    const o: AnyOption = barOption(t, { data, series, diverging: true });
    expect(o.series[0].data[0]).toMatchObject({ value: 12, itemStyle: { color: blue } });
    expect(o.series[0].data[1]).toMatchObject({
      value: -5,
      itemStyle: { color: red, borderRadius: [0, 0, 4, 4] },
    });
    expect(kind(o.series[0].data[2].itemStyle.color)).toBe('hatch');
  });

  it('horizontal: value axis along the bottom, categories top-down', () => {
    const o: AnyOption = barOption(t, { data, series, horizontal: true });
    expect(o.xAxis.type).toBe('value');
    expect(o.yAxis).toMatchObject({
      type: 'category',
      inverse: true,
      data: ['Rice', 'Oil', 'Flour'],
    });
    expect(o.series[0].itemStyle.borderRadius).toEqual([0, 4, 4, 0]);
  });

  it('percent: stacked to 100 % with a percent axis', () => {
    const two: BarSeries[] = [
      { key: 'a', label: 'Cash', tone: 1 },
      { key: 'b', label: 'UPI', tone: 2 },
    ];
    const rows: BarDatum[] = [
      { id: 'x', label: 'Mon', values: { a: 1, b: 3 }, display: { a: '₹1', b: '₹3' } },
    ];
    const o: AnyOption = barOption(t, { data: rows, series: two, percent: true });
    expect(o.series[0]).toMatchObject({ stack: 'all', data: [25] });
    expect(o.series[1].data).toEqual([75]);
    expect(o.yAxis.axisLabel.formatter(100)).toBe('100%');
    expect(tip(o, 0)).toContain('₹3 · 75%');
  });

  it('marks on a horizontal chart run across the x axis; money scale in the outlet currency', () => {
    const o: AnyOption = barOption(t, {
      data,
      series,
      horizontal: true,
      marks: [{ id: 't', value: 10, label: 'Target' }],
      scale: { kind: 'money', currency: 'AED' },
    });
    expect(o.series[0].markLine.data[0].xAxis).toBe(10);
    expect(o.xAxis.axisLabel.formatter(150000)).toMatch(/^AED\s150K$/);
  });
});

describe('comboOption', () => {
  it('bars under lines on one axis, never a second y-axis', () => {
    const o: AnyOption = comboOption(t, {
      data: DAYS,
      bars: [SERIES[0]!],
      lines: [{ key: 'online', label: '7-day average', tone: 2 }],
      scale: { kind: 'money', currency: 'INR' },
    });
    expect(Array.isArray(o.yAxis)).toBe(false);
    expect(o.series.map((s: AnyOption) => s.type)).toEqual(['bar', 'line']);
    expect(o.series[1].z).toBeGreaterThan(o.series[0].z);
    expect(o.series[0].data[0]).toBe(30);
    expect(kind(o.series[0].data[2].itemStyle.color)).toBe('hatch');
    expect(tip(o, 0)).toContain('7-day average');
  });

  it('stacked bars share their own stack', () => {
    const o: AnyOption = comboOption(t, { data: DAYS, bars: SERIES, lines: [], stacked: true });
    expect(o.series.every((s: AnyOption) => s.stack === 'bars')).toBe(true);
  });
});

describe('scatterOption', () => {
  const points: ScatterPoint[] = [
    {
      id: 'p1',
      label: 'Paneer tikka',
      x: 320,
      y: 41,
      size: 100,
      display: { x: '₹320', y: '41', size: '₹13,120' },
    },
    {
      id: 'p2',
      label: 'Dal <makhani>',
      x: 260,
      y: 70,
      size: 25,
      group: 'veg',
      display: { x: '₹260', y: '70' },
    },
  ];
  const groups = [
    { key: 'grill', label: 'Grill', tone: 1 as const },
    { key: 'veg', label: 'Curries', tone: 2 as const },
  ];

  it('one series per group in fixed tone order; translucent dots with a page ring', () => {
    const o: AnyOption = scatterOption(t, { points, groups, xLabel: 'Price', yLabel: 'Sold' });
    expect(o.series.map((s: AnyOption) => s.name)).toEqual(['Grill', 'Curries']);
    expect(o.series[0].data[0]).toMatchObject({ id: 'p1', value: [320, 41] });
    expect(o.series[0].itemStyle).toMatchObject({ borderColor: t.background, borderWidth: 1 });
    expect(o.xAxis).toMatchObject({ type: 'value', scale: true, name: 'Price' });
  });

  it('bubble sizes follow the square root of the value (area-true)', () => {
    expect(bubbleSize(100, 100)).toBe(60);
    expect(bubbleSize(25, 100)).toBe(36);
    expect(bubbleSize(0, 100)).toBe(12);
    expect(bubbleSize(undefined, 100)).toBe(9);
  });

  it('item tooltip with the caller strings, escaped', () => {
    const o: AnyOption = scatterOption(t, {
      points,
      groups,
      xLabel: 'Price',
      yLabel: 'Sold',
      sizeLabel: 'Revenue',
    });
    expect(o.tooltip.trigger).toBe('item');
    const html = o.tooltip.formatter({ data: { id: 'p2' } }) as string;
    expect(html).toContain('Dal &lt;makhani&gt;');
    expect(html).not.toContain('Revenue');
    expect(o.tooltip.formatter({ data: { id: 'p1' } })).toContain('₹13,120');
    expect(o.tooltip.formatter({ data: { id: 'nope' } })).toBe('');
  });

  it('large data draws in one pass; marks per axis', () => {
    const many = Array.from({ length: LARGE_SCATTER + 1 }, (_, i) => ({
      id: String(i),
      label: String(i),
      x: i,
      y: i,
      display: { x: '', y: '' },
    }));
    const o: AnyOption = scatterOption(t, {
      points: many,
      groups,
      xLabel: 'x',
      yLabel: 'y',
      marks: [{ id: 'ax', value: 5, label: 'Avg price', axis: 'x' }],
    });
    expect(o.series[0].large).toBe(true);
    expect(o.series[0].markLine.data[0].xAxis).toBe(5);
  });
});

describe('waterfallOption', () => {
  const steps: WaterfallStep[] = [
    { id: 'g', label: 'Gross', value: 1000, total: true, display: '₹1,000' },
    { id: 'd', label: 'Discounts', value: -150, display: '−₹150', runningDisplay: '₹850' },
    { id: 'r', label: 'Refunds', value: -900, display: '−₹900', runningDisplay: '−₹50' },
    { id: 't', label: 'Tips', value: 80, pending: true, display: '₹80', runningDisplay: '₹30' },
    { id: 'n', label: 'Net', value: 30, total: true, display: '₹30' },
  ];

  it('steps float from the running figure; totals stand on zero', () => {
    expect(waterfallBars(steps)).toEqual([
      { base: 0, delta: 1000, kind: 'total' },
      { base: 1000, delta: -150, kind: 'decrease' },
      { base: 850, delta: -900, kind: 'decrease' },
      { base: -50, delta: 80, kind: 'increase' },
      { base: 0, delta: 30, kind: 'total' },
    ]);
  });

  it('an invisible base and the signed step, stacked with stackStrategy all (crosses zero)', () => {
    const o: AnyOption = waterfallOption(t, {
      steps,
      valueLabel: 'Change',
      runningLabel: 'Running',
    });
    const [base, bar] = o.series;
    expect(base).toMatchObject({ stack: 'waterfall', stackStrategy: 'all', silent: true });
    expect(base.itemStyle.color).toBe('transparent');
    expect(base.data).toEqual([0, 1000, 850, -50, 0]);
    expect(bar.stackStrategy).toBe('all');
    expect(bar.data.map((d: AnyOption) => d.value)).toEqual([1000, -150, -900, 80, 30]);
  });

  it('totals in lime (the answer), decreases destructive, a pending step hatched', () => {
    const o: AnyOption = waterfallOption(t, {
      steps,
      valueLabel: 'Change',
      runningLabel: 'Running',
    });
    const fills = o.series[1].data.map((d: AnyOption) => d.itemStyle.color);
    expect(fills[0]).toBe(t.color('var(--primary)'));
    expect(fills[1]).toBe(red);
    expect(kind(fills[3])).toBe('hatch');
    expect(tip(o, 2)).toContain('−₹900');
    expect(tip(o, 2)).toContain('−₹50');
    expect(tip(o, 0)).not.toContain('Running');
  });
});

describe('rangeOption', () => {
  const data: RangeDatum[] = [
    {
      id: '1',
      label: 'Mon',
      low: 80,
      high: 2400,
      mid: 420,
      display: { low: '₹80', high: '₹2,400', mid: '₹420' },
    },
    { id: '2', label: 'Tue', low: null, high: null, display: { low: '', high: '' } },
    {
      id: '3',
      label: 'Wed',
      low: -20,
      high: 300,
      mid: 120,
      display: { low: '−₹20', high: '₹300', mid: '₹120' },
    },
  ];

  it('band: a lower edge and the spread stacked on it (all signs), plus the middle line', () => {
    const o: AnyOption = rangeOption(t, {
      data,
      lowLabel: 'Smallest',
      highLabel: 'Largest',
      midLabel: 'Median',
    });
    const [lower, band, mid] = o.series;
    expect(lower).toMatchObject({
      type: 'line',
      stack: 'range',
      stackStrategy: 'all',
      data: [80, null, -20],
    });
    expect(band.data).toEqual([2320, null, 320]);
    expect(band.areaStyle.color).toBe(t.alpha(lime, 0.18));
    expect(mid).toMatchObject({ name: 'Median', data: [420, null, 120] });
    expect(tip(o, 0)).toContain('₹2,400');
    expect(tip(o, 1)).toBe('');
  });

  it('bars: floating bars from low to high, the middle as a tick', () => {
    const o: AnyOption = rangeOption(t, {
      data,
      lowLabel: 'Fastest',
      highLabel: 'Slowest',
      midLabel: 'Median',
      variant: 'bars',
    });
    expect(o.series[0]).toMatchObject({ type: 'bar', itemStyle: { color: 'transparent' } });
    expect(o.series[1]).toMatchObject({ type: 'bar', data: [2320, null, 320] });
    expect(o.series[2]).toMatchObject({ symbol: 'rect', showSymbol: true });
  });

  it('no middle line without a label or values', () => {
    expect(rangeHasMid({ data, midLabel: undefined })).toBe(false);
    const o: AnyOption = rangeOption(t, { data, lowLabel: 'a', highLabel: 'b' });
    expect(o.series).toHaveLength(2);
  });
});
