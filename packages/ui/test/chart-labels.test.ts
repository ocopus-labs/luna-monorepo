import { describe, expect, it } from 'vitest';
import { barOption } from '../src/charts/options/bar';
import { comboOption } from '../src/charts/options/combo';
import { categoryLabels, namedFits, wrapLabel } from '../src/charts/options/labels';
import { rangeOption } from '../src/charts/options/range';
import {
  BREAK_RATIO,
  MIN_BAR,
  waterfallBars,
  waterfallBreak,
  waterfallHorizontal,
  waterfallOption,
  type WaterfallStep,
} from '../src/charts/options/waterfall';
import { fakeTheme } from './fixtures/chart-theme';

/**
 * VIZ-2 review: no category label is hidden by collision, and a waterfall
 * stays readable when its totals dwarf its steps. The fake theme measures
 * 6 px a character at 12 px.
 */

type AnyOption = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const t = fakeTheme();
const rows = (labels: string[]) =>
  labels.map((label, i) => ({ id: String(i), label, values: { v: i + 1 }, display: { v: '' } }));
const days = Array.from({ length: 21 }, (_, i) => `${i + 1} Oct`);

describe('category labels', () => {
  it('all fit: every label on one line, nothing hidden by overlap', () => {
    expect(categoryLabels(t, ['Mon', 'Tue'], { width: 800, kind: 'named' })).toEqual({
      interval: 0,
      hideOverlap: false,
    });
  });

  it('named labels that do not fit are all shown, wrapped by words, cut with … past two lines', () => {
    const fit: AnyOption = categoryLabels(t, ['Andheri West (Lokhandwala)', 'Bandra'], {
      width: 200,
      kind: 'named',
    });
    expect(fit).toMatchObject({ interval: 0, hideOverlap: false });
    // 72 px a slot, 64 px of room: 10 characters a line.
    expect(fit.formatter('Andheri West (Lokhandwala)')).toBe('Andheri\nWest (Lok…');
    expect(wrapLabel(t, { text: 'Service charge', room: 200 })).toEqual(['Service charge']);
    expect(wrapLabel(t, { text: 'Supercalifragilistic', room: 60 })).toEqual(['Supercali…']);
  });

  it('ordered labels (days) thin to a regular stride, never at random', () => {
    expect(categoryLabels(t, days, { width: 700, kind: 'ordered' })).toEqual({
      interval: 1,
      hideOverlap: false,
    });
  });

  it('size unknown (first frame, server): treat as fitting', () => {
    expect(categoryLabels(t, ['A very long name indeed'], { width: 0, kind: 'named' })).toEqual({
      interval: 0,
      hideOverlap: false,
    });
  });

  it('BarChart (named by default), Range bars (named) and Combo (ordered) fit their labels', () => {
    const long = ['Andheri West (Lokhandwala)', 'Bandra Linking Road', 'Powai Hiranandani'];
    const bar: AnyOption = barOption(t, {
      data: rows(long),
      series: [{ key: 'v', label: 'Sales', tone: 1 }],
      width: 300,
    });
    expect(bar.xAxis.axisLabel).toMatchObject({ interval: 0, hideOverlap: false });
    expect(typeof bar.xAxis.axisLabel.formatter).toBe('function');
    const range: AnyOption = rangeOption(t, {
      data: long.map((label, i) => ({
        id: String(i),
        label,
        low: 1,
        high: 2,
        display: { low: '1', high: '2' },
      })),
      lowLabel: 'Fastest',
      highLabel: 'Slowest',
      variant: 'bars',
      width: 300,
    });
    expect(range.xAxis.axisLabel.interval).toBe(0);
    expect(typeof range.xAxis.axisLabel.formatter).toBe('function');
    const combo: AnyOption = comboOption(t, {
      data: rows(days),
      bars: [{ key: 'v', label: 'Sales', tone: 1 }],
      lines: [],
      width: 700,
    });
    expect(combo.xAxis.axisLabel).toMatchObject({ interval: 1, hideOverlap: false });
  });

  it('a horizontal bar chart names every row', () => {
    const o: AnyOption = barOption(t, {
      data: rows(['a', 'b']),
      series: [{ key: 'v', label: 'Sales', tone: 1 }],
      horizontal: true,
      width: 100,
    });
    expect(o.yAxis.axisLabel).toMatchObject({ interval: 0, hideOverlap: false });
  });
});

describe('waterfall readability', () => {
  const gross: WaterfallStep[] = [
    { id: 'g', label: 'Gross', value: 1842000, total: true, display: '₹18,42,000' },
    { id: 'd', label: 'Discounts', value: -112400, display: '−₹1,12,400' },
    { id: 'c', label: 'Comps', value: -38200, display: '−₹38,200' },
    { id: 't', label: 'Tips', value: 26100, pending: true, display: '+₹26,100' },
    { id: 'n', label: 'Net', value: 1717500, total: true, display: '₹17,17,500' },
  ];
  const opts = { valueLabel: 'Change', runningLabel: 'Running' };

  it('totals far above narrow steps: the axis is cut from zero to under the band', () => {
    expect(waterfallBreak(waterfallBars(gross))).toEqual({ start: 0, end: 1600000 });
    const o: AnyOption = waterfallOption(t, { steps: gross, ...opts });
    expect(o.yAxis.breaks).toEqual([{ start: 0, end: 1600000, gap: '12%' }]);
    expect(o.yAxis.breakArea).toMatchObject({
      show: true,
      expandOnClick: false,
      zigzagMinSpan: 8,
      zigzagMaxSpan: 8,
    });
  });

  it('no cut when the chart crosses zero or the steps are a large share of the total', () => {
    const crossing: WaterfallStep[] = [
      { id: 'o', label: 'Open', value: 500, total: true, display: '' },
      { id: 'p', label: 'Payout', value: -1800, display: '' },
    ];
    expect(waterfallBreak(waterfallBars(crossing))).toBeNull();
    const wide: WaterfallStep[] = [
      { id: 'o', label: 'Open', value: 100, total: true, display: '' },
      { id: 's', label: 'Sales', value: 100 * BREAK_RATIO * 3, display: '' },
    ];
    expect(waterfallBreak(waterfallBars(wide))).toBeNull();
  });

  it('every step bar has a minimum height and its value label in a text token', () => {
    const bar = (waterfallOption(t, { steps: gross, ...opts }) as AnyOption).series[1];
    expect(bar.barMinHeight).toBe(MIN_BAR);
    expect(bar.label).toMatchObject({ show: true, position: 'top', color: t.foreground });
    expect(bar.label.formatter({ dataIndex: 1 })).toBe('−₹1,12,400');
    expect(bar.labelLayout).toEqual({ hideOverlap: false });
  });

  it('every step is named; too many for the width turns the chart horizontal', () => {
    const many = Array.from({ length: 11 }, (_, i) => ({
      id: String(i),
      label: `Step ${i}`,
      value: 10,
      display: '+10',
    }));
    expect(waterfallHorizontal({ steps: many }, 400)).toBe(true);
    expect(waterfallHorizontal({ steps: many }, 1200)).toBe(false);
    expect(waterfallHorizontal({ steps: many, orientation: 'vertical' }, 400)).toBe(false);
    const o: AnyOption = waterfallOption(t, { steps: many, ...opts, width: 400 });
    expect(o.yAxis).toMatchObject({ type: 'category', inverse: true });
    expect(o.yAxis.axisLabel).toMatchObject({ interval: 0, hideOverlap: false });
    expect(o.series[1].label.position).toBe('right');
    const wide: AnyOption = waterfallOption(t, { steps: many, ...opts, width: 1200 });
    expect(wide.xAxis.axisLabel).toMatchObject({ interval: 0, hideOverlap: false });
  });

  it('namedFits: at least 44 px a category', () => {
    expect(namedFits({ width: 56 + 44 * 5, count: 5 })).toBe(true);
    expect(namedFits({ width: 56 + 43 * 5, count: 5 })).toBe(false);
  });
});
