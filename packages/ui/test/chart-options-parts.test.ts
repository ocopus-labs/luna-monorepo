import { describe, expect, it } from 'vitest';
import {
  bandSegments,
  bulletOption,
  bulletRows,
  type BulletRow,
} from '../src/charts/options/bullet';
import { funnelAlpha, funnelOption, funnelRows, percentText } from '../src/charts/options/funnel';
import {
  bandOf,
  gaugeOption,
  progressOf,
  ratioText,
  sortedBands,
} from '../src/charts/options/gauge';
import {
  groupParts,
  OTHER_ID,
  ringArcs,
  scaleText,
  shareTexts,
  type PartDatum,
} from '../src/charts/options/parts';
import { pieOption, sliceTooltipRows } from '../src/charts/options/pie';
import { radarOption, radarPoint, axisTop, type RadarSeries } from '../src/charts/options/radar';
import { radialBarOption, radialRows } from '../src/charts/options/radial-bar';
import { petal, roseOption, roseStride } from '../src/charts/options/rose';
import { minSliceShare, sunburstOption } from '../src/charts/options/sunburst';
import {
  treemapLeftOut,
  treemapModel,
  treemapRows,
  type TreemapItem,
} from '../src/charts/options/treemap';
import {
  layoutLevel,
  squarify,
  TILE_MIN_H,
  TILE_MIN_W,
  tileText,
  treemapLayout,
  treemapOption,
} from '../src/charts/options/treemap-layout';
import { cellRect, waffleCells, waffleCounts, waffleOption } from '../src/charts/options/waffle';
import { fakeTheme, type FakeFill } from './fixtures/chart-theme';

/**
 * VIZ-3 (charts-plan §6): the part-of-whole, radial and KPI option builders
 * and their maths, asserted as data with the DOM-free theme. The pixels are
 * pinned by the visual baselines (*Charts/Part of whole*, *Charts/Radial and
 * KPI*).
 */

type AnyOption = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const t = fakeTheme();
const lime = t.color('var(--primary)');
const INR = { kind: 'money', currency: 'INR' } as const;
const rs = (v: number) => scaleText(INR)(v);
const part = (id: string, value: number, extra: Partial<PartDatum> = {}): PartDatum => ({
  id,
  label: id.toUpperCase(),
  value,
  display: rs(value),
  ...extra,
});
const group = (data: PartDatum[], o: { max?: number; minShare?: number } = {}) =>
  groupParts(data, { ...o, scale: INR, otherLabel: 'Other' });

describe('part-of-whole grouping', () => {
  it('sorts biggest first and keeps every part when there are few', () => {
    const g = group([part('cash', 20), part('upi', 50), part('card', 30)]);
    expect(g.slices.map((s) => s.id)).toEqual(['upi', 'card', 'cash']);
    expect(g.slices.map((s) => s.shareText)).toEqual(['50%', '30%', '20%']);
    expect(g.total).toBe(100);
  });

  it('colour follows the item, never its rank: a part keeps its place-in-list tone', () => {
    const g = group([part('a', 10), part('b', 90)]);
    expect(g.slices.find((s) => s.id === 'a')?.tone).toBe(1);
    expect(g.slices.find((s) => s.id === 'b')?.tone).toBe(2);
    // The caller's tone wins.
    expect(group([part('a', 10, { tone: 5 })]).slices[0]?.tone).toBe(5);
  });

  it('folds the rest past `max` into one grey Other, which says what it holds', () => {
    const data = Array.from({ length: 20 }, (_, i) => part(`c${i}`, 1000 - i * 40));
    const g = group(data);
    expect(g.slices).toHaveLength(6);
    const other = g.slices[5]!;
    expect(other.id).toBe(OTHER_ID);
    expect(other.tone).toBe('muted');
    expect(other.members).toHaveLength(15);
    expect(other.value).toBe(
      g.slices.reduce((a, s) => a + s.value, 0) -
        g.slices.slice(0, 5).reduce((a, s) => a + s.value, 0),
    );
    // Every item is still in the text equivalent.
    expect(g.items).toHaveLength(20);
  });

  it('a single leftover stays itself: "Other · 1 item" would say less', () => {
    const g = group([part('a', 600), part('b', 390), part('c', 10)]);
    expect(g.slices.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(
      group([part('a', 600), part('b', 390), part('c', 6), part('d', 4)])
        .slices.at(-1)
        ?.members?.map((d) => d.id),
    ).toEqual(['c', 'd']);
  });

  it('leaves out figures below zero or missing (and says which), skips zeros', () => {
    const g = group([part('a', 50), part('refund', -20), part('gift', Number.NaN), part('z', 0)]);
    expect(g.leftOut.map((d) => d.id)).toEqual(['refund', 'gift']);
    expect(g.slices.map((s) => s.id)).toEqual(['a']);
    expect(g.slices[0]?.shareText).toBe('100%');
  });

  it('a zero total has no parts (the chart shows its empty state)', () => {
    const g = group([part('a', 0), part('b', 0)]);
    expect(g.slices).toEqual([]);
    expect(g.total).toBe(0);
  });

  it('shares add up to 100 (largest remainder) and a sliver reads <1%', () => {
    expect(shareTexts([1, 1, 1])).toEqual(['34%', '33%', '33%']);
    expect(shareTexts([990, 10])).toEqual(['99%', '1%']);
    expect(shareTexts([9990, 10])).toEqual(['100%', '<1%']);
  });

  it('formats the figures it adds up in the outlet currency, compact from one lakh', () => {
    expect(scaleText(INR)(98_450)).toBe('₹98,450');
    expect(scaleText(INR)(2_50_000)).toBe('₹2.5L');
    expect(scaleText({ kind: 'money', currency: 'AED' })(9_800)).toMatch(/^AED\s9,800$/);
    expect(scaleText({ kind: 'count' })(1234.4)).toBe('1,234');
  });

  it('ring arcs for the Kpi donut leave a gap between parts, none for one part', () => {
    const arcs = ringArcs(
      [
        { id: 'a', share: 0.5 },
        { id: 'b', share: 0.5 },
      ],
      100,
      2,
    );
    expect(arcs).toEqual([
      { id: 'a', start: 1, length: 48 },
      { id: 'b', start: 51, length: 48 },
    ]);
    expect(ringArcs([{ id: 'a', share: 1 }], 100, 2)).toEqual([{ id: 'a', start: 0, length: 100 }]);
  });
});

describe('PieChart / DonutChart option', () => {
  const g = group([part('upi', 60), part('card', 30), part('cash', 10, { pending: true })]);

  it('a donut is a ring with no canvas labels (the legend names every slice)', () => {
    const o = pieOption(t, { slices: g.slices, hole: true }) as AnyOption;
    const s = o.series[0];
    expect(s.radius).toEqual(['66%', '96%']);
    expect(s.label.show).toBe(false);
    expect(s.sort).toBe(false);
    expect(s.itemStyle.borderColor).toBe(t.background);
    expect(s.padAngle).toBeGreaterThan(0);
    expect(pieOption(t, { slices: g.slices }).series[0]?.radius).toEqual(['0%', '96%']);
  });

  it('a pending part is hatched ("not yet"), Other is grey', () => {
    const o = pieOption(t, { slices: g.slices, hole: true }) as AnyOption;
    expect((o.series[0].data[2].itemStyle.color as FakeFill).kind).toBe('hatch');
    const many = group(Array.from({ length: 9 }, (_, i) => part(`x${i}`, 100 - i)));
    const other = pieOption(t, { slices: many.slices }).series[0]!.data.at(-1) as AnyOption;
    expect(other.itemStyle.color).toBe(t.alpha(t.muted, 0.4));
  });

  it('the Other tooltip names its biggest items and how many more', () => {
    const many = group(Array.from({ length: 12 }, (_, i) => part(`x${i}`, 100 - i)));
    const rows = sliceTooltipRows(t, many.slices.at(-1)!);
    expect(rows.map((r) => r.label)).toEqual(['Value', 'Share', 'X5', 'X6', 'X7', 'X8', '+3 more']);
  });

  it('a tap shows the tooltip card (touch-friendly item trigger)', () => {
    const o = pieOption(t, { slices: g.slices, hole: true }) as AnyOption;
    expect(o.tooltip.trigger).toBe('item');
    expect(o.tooltip.triggerOn).toBe('mousemove|click');
    expect(o.tooltip.formatter({ data: { id: 'upi' } })).toContain('60%');
  });

  it('draws without animating under reduced motion', () => {
    const o = pieOption(fakeTheme({ motion: false }), { slices: g.slices }) as AnyOption;
    expect(o.animation).toBe(false);
  });
});

describe('WaffleChart', () => {
  it('cells add up to 100 and every part gets at least one', () => {
    const counts = waffleCounts([{ share: 0.994 }, { share: 0.003 }, { share: 0.003 }]);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(100);
    expect(counts[1]).toBe(1);
    expect(counts[2]).toBe(1);
    expect(waffleCells([2, 1])).toEqual([0, 0, 1]);
  });

  it('lays out a centred 10 × 10 grid with 2 px gaps', () => {
    expect(cellRect(0, 300, 218)).toEqual({ x: 41, y: 0, width: 20, height: 20 });
    expect(cellRect(11, 300, 218)).toMatchObject({ x: 63, y: 22 });
  });

  it('draws 100 custom cells, hatched for a pending part', () => {
    const g = group([part('paid', 80), part('due', 20, { pending: true })]);
    const o = waffleOption(t, { slices: g.slices }) as AnyOption;
    const s = o.series[0];
    expect(s.type).toBe('custom');
    expect(s.data).toHaveLength(100);
    const cell = s.renderItem({ dataIndex: 99 }, { getWidth: () => 218, getHeight: () => 218 });
    expect((cell.style.fill as FakeFill).kind).toBe('hatch');
  });
});

describe('FunnelChart', () => {
  const steps = [
    { id: 'v', label: 'Viewed', value: 1000, display: '1,000' },
    { id: 'c', label: 'Cart', value: 400, display: '400' },
    { id: 'x', label: 'Unknown', value: Number.NaN, display: '' },
    { id: 'p', label: 'Paid', value: 0, display: '0' },
    { id: 'r', label: 'Reviewed', value: 0, display: '0' },
  ];

  it('keeps the caller order and says the conversion from the step before', () => {
    const { rows, leftOut } = funnelRows(steps);
    expect(rows.map((r) => r.id)).toEqual(['v', 'c', 'p', 'r']);
    expect(leftOut.map((s) => s.id)).toEqual(['x']);
    expect(rows.map((r) => r.fromPreviousText)).toEqual([null, '40%', '0%', null]);
    expect(rows.map((r) => r.ofFirstText)).toEqual(['100%', '40%', '0%', '0%']);
  });

  it('percent text: whole from 10 %, one decimal below, <0.1% for a sliver', () => {
    expect(percentText(0.623)).toBe('62%');
    expect(percentText(0.0456)).toBe('4.6%');
    expect(percentText(0.0004)).toBe('<0.1%');
    expect(percentText(null)).toBe('—');
  });

  it('one tone fading step by step (an ordinal ramp), never sorted, a zero still drawn', () => {
    const o = funnelOption(t, { rows: funnelRows(steps).rows }) as AnyOption;
    const s = o.series[0];
    expect(s.sort).toBe('none');
    expect(s.minSize).toBe('6%');
    expect(s.label.show).toBe(false);
    expect(funnelAlpha(0, 4)).toBe(1);
    expect(funnelAlpha(3, 4)).toBe(0.45);
  });
});

const STOCK: TreemapItem[] = [
  {
    id: 'dairy',
    label: 'Dairy',
    children: [
      { id: 'paneer', label: 'Paneer', value: 500 },
      { id: 'cream', label: 'Cream', value: 300 },
      { id: 'bad', label: 'Adjustment', value: -40 },
    ],
  },
  { id: 'meat', label: 'Meat', children: [{ id: 'chicken', label: 'Chicken', value: 1200 }] },
];

describe('treemap model and layout', () => {
  it('squarify fills the box exactly, rectangles inside it', () => {
    const rects = squarify([6, 6, 4, 3, 2, 2, 1], { x: 0, y: 0, w: 600, h: 400 });
    const area = rects.reduce((a, r) => a + r.w * r.h, 0);
    expect(area).toBeCloseTo(600 * 400, 3);
    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(-1e-9);
      expect(r.x + r.w).toBeLessThanOrEqual(600 + 1e-6);
      expect(r.y + r.h).toBeLessThanOrEqual(400 + 1e-6);
    }
  });

  it('every drawn tile holds its label: small tiles fold into Other until all fit', () => {
    const items = Array.from({ length: 30 }, (_, i) => ({
      id: `d${i}`,
      label: `Dish ${i}`,
      value: Math.round(92_000 / (1 + i * 0.55)),
    }));
    const model = treemapModel({ items, scale: INR, minShare: 0, maxTiles: 40 });
    const tiles = layoutLevel(
      model.nodes,
      { x: 0, y: 0, w: 760, h: 288 },
      {
        minW: TILE_MIN_W,
        minH: TILE_MIN_H,
        format: rs,
        total: model.total,
      },
    );
    for (const tile of tiles) {
      expect(tile.rect.w).toBeGreaterThanOrEqual(TILE_MIN_W);
      expect(tile.rect.h).toBeGreaterThanOrEqual(TILE_MIN_H);
    }
    const other = tiles.find((x) => x.node.id === OTHER_ID);
    expect(other?.node.members?.length).toBeGreaterThan(0);
    // Nothing is lost: drawn tiles + Other's members = every dish.
    expect(tiles.length - 1 + (other?.node.members?.length ?? 0)).toBe(30);
  });

  it('groups get a frame with a header; a group whose items all fold is one tile', () => {
    const model = treemapModel({ items: STOCK, scale: INR, minShare: 0 });
    const big = treemapLayout(model, { width: 600, height: 300 }, { format: rs });
    expect(big.groups.map((g) => g.node.id).sort()).toEqual(['dairy', 'meat']);
    const small = treemapLayout(model, { width: 150, height: 120 }, { format: rs });
    expect(small.tiles.every((x) => !x.node.children?.length)).toBe(true);
  });

  it('drilled into a group, its items fill the whole box', () => {
    const model = treemapModel({ items: STOCK, scale: INR, minShare: 0 });
    const l = treemapLayout(model, { width: 600, height: 300 }, { focus: 'dairy', format: rs });
    expect(l.groups).toEqual([]);
    expect(l.tiles.map((x) => x.node.id)).toEqual(['paneer', 'cream']);
  });

  it('tile text wraps the name by words and never breaks the figure', () => {
    const node = {
      id: 'x',
      label: 'Chicken curry cut boneless',
      value: 1,
      display: '₹1,12,400',
      tone: 1 as const,
      share: 1,
      shareText: '',
    };
    // 6 px a character in the fake theme: 80 px wide, 2 name lines + figure.
    expect(tileText(t, node, { x: 0, y: 0, w: 96, h: 70 })).toBe(
      'Chicken curry\ncut boneless\n₹1,12,400',
    );
  });

  it('the table lists every item with its group, shares adding to 100, and what was left out', () => {
    const rows = treemapRows(STOCK, INR);
    expect(rows.map((r) => `${r.group}/${r.label}/${r.shareText}`)).toEqual([
      'Meat/Chicken/60%',
      'Dairy/Paneer/25%',
      'Dairy/Cream/15%',
    ]);
    expect(treemapLeftOut(STOCK).map((d) => d.id)).toEqual(['bad']);
  });

  it('draws with the custom series only after the box is measured', () => {
    const model = treemapModel({ items: STOCK, scale: INR, minShare: 0 });
    expect(treemapOption(t, { model, format: rs }, { width: 0, height: 0 }).series).toEqual([]);
    const o = treemapOption(t, { model, format: rs }, { width: 600, height: 300 }) as AnyOption;
    expect(o.series[0].type).toBe('custom');
    expect(o.tooltip.formatter({ data: { id: 'dairy/paneer' } })).toContain('Dairy › Paneer');
  });
});

describe('SunburstChart', () => {
  it('an outer slice needs room for a line of text at this size', () => {
    expect(minSliceShare(undefined)).toBe(0.03);
    expect(minSliceShare({ width: 320, height: 320 })).toBeCloseTo(
      16 / (2 * Math.PI * 160 * 0.7),
      4,
    );
  });

  it('groups inside with no labels (the legend names them), items outside named radially', () => {
    const model = treemapModel({ items: STOCK, scale: INR, minShare: 0.03 });
    const o = sunburstOption(t, { model }, { width: 320, height: 320 }) as AnyOption;
    const s = o.series[0];
    expect(s.levels[1].label.show).toBe(false);
    expect(s.levels[2].label.rotate).toBe('radial');
    expect(s.nodeClick).toBe(false);
    expect(s.data[0].children[0].label.formatter).toBe('Chicken');
  });
});

describe('RoseChart', () => {
  it("area-true: a petal's radius is the square root of its figure; bad figures are 0", () => {
    expect(petal(49)).toBe(7);
    expect(petal(-4)).toBe(0);
  });

  it("labels thin to a regular stride when they don't fit around the rim", () => {
    const hours = Array.from({ length: 24 }, (_, h) => `${h}:00`);
    expect(roseStride(t, hours, { width: 600, height: 600 })).toBe(1);
    expect(roseStride(t, hours, { width: 160, height: 160 })).toBeGreaterThan(1);
  });

  it('keeps the caller order, marks the highlight in lime, never hides by overlap', () => {
    const data = ['Mon', 'Tue', 'Wed'].map((d, i) => ({
      id: d,
      label: d,
      value: (i + 1) * 9,
      display: `${(i + 1) * 9}`,
    }));
    const o = roseOption(t, { data, highlight: ['Tue'] }, { width: 300, height: 300 }) as AnyOption;
    expect(o.angleAxis.data).toEqual(['Mon', 'Tue', 'Wed']);
    expect(o.angleAxis.axisLabel.hideOverlap).toBe(false);
    expect(o.series[0].data[1].itemStyle.color).toBe(lime);
    expect(o.series[0].data[2].value).toBe(Math.sqrt(27));
  });
});

describe('GaugeChart / ProgressRing maths', () => {
  it('clamps the drawn arc but keeps the true share', () => {
    expect(progressOf(60, 50)).toEqual({ drawn: 1, ratio: 1.2 });
    expect(progressOf(-5, 50)).toEqual({ drawn: 0, ratio: -0.1 });
    expect(progressOf(5, 0)).toEqual({ drawn: 0, ratio: null });
    expect(ratioText(1.2)).toBe('120%');
    expect(ratioText(null)).toBe('—');
  });

  it("bands: sorted, the value's band, its tone on the arc", () => {
    const bands = sortedBands([
      { to: 60, tone: 'primary', label: 'On track' },
      { to: 30, tone: 'destructive', label: 'Behind' },
      { to: Number.NaN, tone: 'warning', label: 'x' },
    ]);
    expect(bands.map((b) => b.label)).toEqual(['Behind', 'On track']);
    expect(bandOf(bands, 10)?.label).toBe('Behind');
    expect(bandOf(bands, 99)?.label).toBe('On track');
    const o = gaugeOption(t, { value: 10, max: 60, target: 50, bands }) as AnyOption;
    expect(o.series[0].progress.itemStyle.color).toBe(t.color('var(--destructive)'));
    // Track, outer band ring, target tick.
    expect(o.series).toHaveLength(3);
    expect(o.series[2].pointer.show).toBe(true);
    expect(o.series[2].data[0].value).toBe(50);
  });

  it('without bands the arc is lime, and a value past max fills the track', () => {
    const o = gaugeOption(t, { value: 90, max: 60 }) as AnyOption;
    expect(o.series).toHaveLength(1);
    expect(o.series[0].progress.itemStyle.color).toBe(lime);
    expect(o.series[0].data[0].value).toBe(60);
  });
});

describe('RadialBar', () => {
  const items = [
    { id: 'a', label: 'Andheri', value: 107, target: 100, display: '107', targetDisplay: '100' },
    { id: 'b', label: 'Bandra', value: 50, target: 100, display: '50', targetDisplay: '100' },
    { id: 'c', label: 'No target', value: 5, target: 0, display: '5', targetDisplay: '—' },
  ];

  it('says the share of each target and whether it was reached', () => {
    const rows = radialRows(items);
    expect(rows.map((r) => [r.ratioText, r.reached])).toEqual([
      ['107%', true],
      ['50%', false],
      ['—', false],
    ]);
  });

  it('rings stop at 100 % (the open quarter keeps the names), reached ones in lime', () => {
    const o = radialBarOption(t, { rows: radialRows(items) }) as AnyOption;
    const andheri = o.series[0].data.find((d: AnyOption) => d.id === 'a');
    expect(andheri.value).toBe(100);
    expect(andheri.itemStyle.color).toBe(lime);
    expect(o.radiusAxis.axisLabel.hideOverlap).toBe(false);
    expect(o.radiusAxis.axisLabel.formatter('a')).toBe('Andheri {p|107%}');
  });
});

describe('RadarChart', () => {
  const series: RadarSeries[] = [
    { key: 'a', label: 'A', tone: 1, values: { s: 50, t: 10 }, display: { s: '50', t: '10 min' } },
    {
      key: 'b',
      label: 'B',
      tone: 2,
      values: { s: 100, t: 20 },
      display: { s: '100', t: '20 min' },
    },
  ];
  const axes = [
    { key: 's', label: 'Sales' },
    { key: 't', label: 'Ticket time', max: 30, invert: true },
  ];

  it('each axis runs to its own top; lower-is-better axes are flipped', () => {
    expect(axisTop(axes[0]!, series)).toBe(100);
    expect(axisTop(axes[1]!, series)).toBe(30);
    expect(radarPoint(10, 30, true)).toBeCloseTo(2 / 3);
    expect(radarPoint(null, 30)).toBeNull();
  });

  it('draws normalised profiles and names every axis', () => {
    const o = radarOption(t, { axes, series }) as AnyOption;
    expect(o.radar.indicator.map((i: AnyOption) => i.max)).toEqual([1, 1]);
    expect(o.series[0].data[0].value).toEqual([0.5, 1 - 10 / 30]);
    expect(o.radar.axisName.formatter('Ticket time')).toBe('Ticket time');
    expect(o.tooltip.formatter({ dataIndex: 1 })).toContain('20 min');
  });
});

describe('BulletChart', () => {
  const rows: BulletRow[] = [
    {
      id: 'a',
      label: 'Andheri',
      value: 110,
      target: 100,
      display: '110',
      targetDisplay: '100',
      bands: [50, 80, 120],
    },
    { id: 'b', label: 'Bandra', value: 60, target: 100, display: '60', targetDisplay: '100' },
  ];

  it('band edges become stacked steps; the value bar is centred on its own axis', () => {
    expect(bandSegments([80, 50, 120, Number.NaN])).toEqual([50, 30, 40]);
    const o = bulletOption(t, { rows: bulletRows(rows) }) as AnyOption;
    expect(o.yAxis).toHaveLength(2);
    const value = o.series.find((s: AnyOption) => s.yAxisIndex === 1);
    expect(value.data[0].itemStyle.color).toBe(lime);
    expect(value.data[1].itemStyle.color).toBe(t.color('var(--chart-3)'));
    const tick = o.series.find((s: AnyOption) => s.type === 'scatter');
    expect(tick.data).toEqual([
      [100, 0],
      [100, 1],
    ]);
  });

  it('every row is named with its share of the target', () => {
    const o = bulletOption(t, { rows: bulletRows(rows) }) as AnyOption;
    expect(o.yAxis[0].axisLabel.hideOverlap).toBe(false);
    expect(o.yAxis[0].axisLabel.formatter('a')).toBe('{n|Andheri}\n{p|110% of target}');
  });
});
