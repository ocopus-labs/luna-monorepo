import { describe, expect, it } from 'vitest';
import { chordModel, chordOption } from '../src/charts/options/chord';
import {
  breakLoops,
  cleanFlow,
  flowNote,
  flowRows,
  mergeLinks,
  type FlowLink,
  type FlowNode,
} from '../src/charts/options/flow';
import {
  circleFits,
  collides,
  fitNetwork,
  forceLayout,
  networkModel,
  networkOption,
  type NetworkNode,
} from '../src/charts/options/network';
import { OTHER_ID, scaleText } from '../src/charts/options/parts';
import {
  columnFolds,
  isOtherNode,
  LINE,
  NODE_GAP,
  nodeText,
  sankeyDepths,
  sankeyModel,
  sankeyOption,
  sankeyScale,
  type SankeyNode,
} from '../src/charts/options/sankey';
import {
  streamLeftOut,
  streamModel,
  streamOption,
  streamStride,
} from '../src/charts/options/stream';
import {
  radialTreeModel,
  ROW,
  treeHeight,
  treeModel,
  treeNoFigure,
  treeOption,
  treeRows,
  type TreeDatum,
} from '../src/charts/options/tree';
import type { ChartSeries, SeriesDatum } from '../src/charts/options/cartesian';
import { fakeTheme, type FakeFill } from './fixtures/chart-theme';

/**
 * VIZ-4 (charts-plan §6): the flow, relation and hierarchy builders and
 * their maths, asserted as data with the DOM-free theme. The pixels are
 * pinned by the visual baselines (*Charts/Flow and hierarchy*).
 */

type AnyOption = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const t = fakeTheme();
const INR = { kind: 'money', currency: 'INR' } as const;
const rs = (v: number) => scaleText(INR)(v);
const node = (id: string, label = id.toUpperCase()): FlowNode => ({ id, label });
const link = (
  source: string,
  target: string,
  value: number,
  extra: Partial<FlowLink> = {},
): FlowLink => ({
  source,
  target,
  value,
  display: rs(value),
  ...extra,
});
const BOX = { width: 640, height: 320 };

describe('flow model', () => {
  const nodes = ['a', 'b', 'c', 'd'].map((id) => node(id));

  it('leaves out bad links and says why: no figure, unknown end, to itself', () => {
    const flow = cleanFlow({
      nodes,
      links: [
        link('a', 'b', 10),
        link('a', 'c', Number.NaN),
        link('b', 'c', -5),
        link('a', 'zz', 4),
        link('c', 'c', 3),
      ],
    });
    expect(flow.links.map((l) => l.key)).toEqual(['a→b']);
    expect(flow.leftOut.figure).toHaveLength(2);
    expect(flow.leftOut.unknown).toHaveLength(1);
    expect(flow.leftOut.loops).toHaveLength(1);
    // A node without a drawn link isn't drawn.
    expect(flow.nodes.map((n) => n.id)).toEqual(['a', 'b']);
    const note = flowNote(flow.byId, flow.leftOut) ?? '';
    expect(note).toContain('A → C');
    expect(note).toContain('A → zz');
    expect(note).toContain('C → C');
  });

  it('adds up duplicate links, keeping pending apart', () => {
    const merged = mergeLinks(
      [link('a', 'b', 10), link('a', 'b', 5), link('a', 'b', 2, { pending: true })],
      rs,
    );
    expect(merged.map((l) => [l.key, l.value])).toEqual([
      ['a→b', 15],
      ['a→b|p', 2],
    ]);
    expect(merged[0]?.display).toBe(rs(15));
    expect(merged[0]?.members).toHaveLength(2);
  });

  it('breaks a loop at its smallest link (a sankey must be acyclic)', () => {
    const links = mergeLinks([link('a', 'b', 50), link('b', 'c', 40), link('c', 'a', 5)], rs);
    const { kept, loops } = breakLoops(links);
    expect(kept.map((l) => l.key)).toEqual(['a→b', 'b→c']);
    expect(loops.map((l) => l.key)).toEqual(['c→a']);
    const flow = cleanFlow({
      nodes,
      links: [link('a', 'b', 50), link('b', 'c', 40), link('c', 'a', 5)],
      acyclic: true,
    });
    expect(flowNote(flow.byId, flow.leftOut)).toMatch(/loop back.*C → A/);
  });

  it('table rows: every flow with its share of its start, adding up to 100 per start', () => {
    const flow = cleanFlow({
      nodes,
      links: [link('a', 'b', 30), link('a', 'c', 70), link('b', 'd', 30)],
    });
    const rows = flowRows(flow);
    expect(rows.map((r) => [r.from, r.to, r.shareText])).toEqual([
      ['A', 'C', '70% of A'],
      ['A', 'B', '30% of A'],
      ['B', 'D', '100% of B'],
    ]);
  });
});

describe('sankey', () => {
  const channels = ['dine', 'take', 'upi', 'card', 'cash'].map((id) => node(id));
  const flows = [
    link('dine', 'upi', 500),
    link('dine', 'card', 300),
    link('take', 'upi', 120),
    link('take', 'cash', 80),
  ];

  it('puts every node in its column: longest path from a start, ends last', () => {
    const flow = cleanFlow({
      nodes: ['a', 'b', 'c', 'd'].map((id) => node(id)),
      links: [link('a', 'b', 5), link('b', 'c', 5), link('a', 'd', 1)],
      acyclic: true,
    });
    const { depth, max } = sankeyDepths(flow.nodes, flow.links);
    expect(max).toBe(2);
    expect(Object.fromEntries(depth)).toEqual({ a: 0, b: 1, c: 2, d: 2 });
  });

  it('scales like ECharts: the fullest column sets the px per unit', () => {
    const cols = [
      { depth: 0, nodes: [{ value: 100 }, { value: 100 }] as SankeyNode[] },
      { depth: 1, nodes: [{ value: 200 }] as SankeyNode[] },
    ];
    expect(sankeyScale(cols, 210)).toBeCloseTo((210 - NODE_GAP) / 200);
  });

  it('a lone tiny node takes the next smallest into "Other"', () => {
    const col = {
      depth: 0,
      nodes: [
        { id: 'a', value: 100 },
        { id: 'b', value: 50 },
        { id: 'c', value: 0.1 },
      ] as SankeyNode[],
    };
    expect([...columnFolds(col, 1, 12)].sort()).toEqual(['b', 'c']);
  });

  it('200 links: at most 12 nodes a column, every node tall enough for a line, nothing lost', () => {
    const skus = Array.from({ length: 20 }, (_, i) => node(`k${i}`));
    const stores = Array.from({ length: 10 }, (_, i) => node(`s${i}`));
    const links = skus.flatMap((k, i) =>
      stores.map((s, j) => link(k.id, s.id, Math.round(4000 / (1 + i * 0.6) / (1 + j * 0.35)))),
    );
    const model = sankeyModel({ nodes: [...skus, ...stores], links, size: BOX });
    const total = links.reduce((a, l) => a + l.value, 0);
    expect(model.links.reduce((a, l) => a + l.value, 0)).toBe(total);
    for (const depth of [0, 1]) {
      const col = model.nodes.filter((n) => n.depth === depth);
      expect(col.length).toBeLessThanOrEqual(12);
    }
    const cols = [0, 1].map((depth) => ({
      depth,
      nodes: model.nodes.filter((n) => n.depth === depth),
    }));
    const k = sankeyScale(cols, BOX.height - 16);
    for (const n of model.nodes) expect(n.value * k + NODE_GAP).toBeGreaterThanOrEqual(LINE);
    const other = model.nodes.find((n) => isOtherNode(n.id) && n.depth === 0);
    expect(other?.members?.length).toBeGreaterThan(0);
    // Every SKU is drawn, either itself or inside "Other".
    for (const s of skus)
      expect(model.nodes.some((n) => n.id === s.id) || model.folded.has(s.id)).toBe(true);
  });

  it('builds an ECharts sankey with our columns, names outside, pending hatched', () => {
    const model = sankeyModel({
      nodes: channels,
      links: [...flows, link('dine', 'cash', 40, { pending: true })],
      size: BOX,
    });
    const o = sankeyOption(t, { model }, BOX) as AnyOption;
    const s = o.series[0];
    expect(s.type).toBe('sankey');
    expect(s.data.find((d: AnyOption) => d.name === 'dine')).toMatchObject({
      depth: 0,
      label: { position: 'left' },
    });
    expect(s.data.find((d: AnyOption) => d.name === 'upi')).toMatchObject({
      depth: 1,
      label: { position: 'right' },
    });
    const pending = s.links.find((l: AnyOption) => l.id === 'dine→cash|p');
    expect((pending.lineStyle.color as FakeFill).kind).toBe('hatch');
    // Links take their start's colour by default (chart-1 for the first start).
    const first = s.links.find((l: AnyOption) => l.id === 'dine→upi');
    expect(first.lineStyle.color).toBe('rgba(100,160,20,0.3)');
    // Nothing to draw before the box is measured.
    expect(sankeyOption(t, { model }, { width: 0, height: 0 }).series).toEqual([]);
  });

  it('colours by the end when asked, and names a node with its figure when it is tall enough', () => {
    const model = sankeyModel({
      nodes: channels,
      links: flows,
      linkColour: 'target',
      scale: INR,
      size: BOX,
    });
    expect(model.nodes.find((n) => n.id === 'upi')?.tone).toBe(1);
    expect(model.nodes.find((n) => n.id === 'dine')?.tone).toBeNull();
    const dine = model.nodes.find((n) => n.id === 'dine') as SankeyNode;
    expect(nodeText(t, dine, { room: 100, k: 0.3 })).toBe(`DINE\n${rs(800)}`);
    expect(nodeText(t, dine, { room: 100, k: 0.001 })).toBe('DINE');
  });

  it('a loop in the input never reaches ECharts', () => {
    const model = sankeyModel({
      nodes: ['a', 'b', 'c'].map((id) => node(id)),
      links: [link('a', 'b', 10), link('b', 'c', 8), link('c', 'a', 2)],
      size: BOX,
    });
    expect(model.links.map((l) => l.key)).toEqual(['a→b', 'b→c']);
    expect(model.flow.leftOut.loops).toHaveLength(1);
  });
});

describe('tree', () => {
  const leaf = (id: string, value?: number): TreeDatum => ({
    id,
    label: id,
    value,
    display: value === undefined ? undefined : rs(value),
  });
  const root: TreeDatum = {
    id: 'menu',
    label: 'Menu',
    children: [
      {
        id: 'mains',
        label: 'Mains',
        children: Array.from({ length: 14 }, (_, i) => leaf(`m${i}`, 100 - i)),
      },
      { id: 'drinks', label: 'Drinks', children: [leaf('tea', 5), leaf('bad', -3)] },
    ],
  };

  it('folds children past the limit into "+N more", biggest first', () => {
    const model = treeModel({ root, maxChildren: 10 });
    const kids = model.root.children[0]!.children;
    const more = kids.at(-1)!;
    expect(kids).toHaveLength(10);
    expect(more.label).toBe('+5 more');
    expect(more.members!.map((d) => d.id)).toEqual(['m9', 'm10', 'm11', 'm12', 'm13']);
    expect(kids[0]!.id).toBe('menu/mains/m0');
  });

  it('grows the box with the leaves: cousins two slots apart, siblings one', () => {
    const model = treeModel({ root, maxChildren: 10 });
    expect(model.leaves).toBe(12);
    expect(model.units).toBe(13);
    expect(treeHeight(model)).toBe(13 * ROW + 16);
    expect(treeHeight(treeModel({ root: { id: 'x', label: 'X' } }))).toBe(224);
  });

  it('a radial tree folds further until every leaf has its line of arc', () => {
    const big: TreeDatum = {
      id: 'r',
      label: 'R',
      children: Array.from({ length: 60 }, (_, i) => leaf(`l${i}`, 60 - i)),
    };
    const model = radialTreeModel({ root: big }, { width: 240, height: 240 }, 40);
    const r = 120 - 40 - 8;
    expect(model.units * 16).toBeLessThanOrEqual(2 * Math.PI * r);
    expect(model.root.children.at(-1)?.members?.length).toBeGreaterThan(0);
  });

  it('lists every node in the table and says which figures are missing', () => {
    const rows = treeRows(root);
    expect(rows).toHaveLength(1 + 2 + 14 + 2);
    expect(rows.find((r) => r.id === 'menu/mains/m13')?.under).toBe('Menu › Mains');
    expect(rows.find((r) => r.id === 'menu/drinks/bad')?.display).toBe('');
    expect(treeNoFigure(root).map((d) => d.id)).toEqual(['bad']);
  });

  it('draws lime only for highlighted nodes; leaves on the right, inner nodes on the left', () => {
    const model = treeModel({ root, highlight: ['m0'] });
    const o = treeOption(
      t,
      { model, tone: 'muted' },
      { width: 640, height: treeHeight(model) },
    ) as AnyOption;
    const top = o.series[0].data[0];
    expect(top.label.position).toBe('left');
    const m0 = top.children[0].children[0];
    expect(m0.label.position).toBe('right');
    expect(m0.itemStyle.color).toBe('rgba(200,240,60,1)');
    expect(m0.label.color).toBe('rgba(80,110,20,1)');
    expect(top.children[0].children[1].itemStyle.color).toBe('rgba(110,110,110,1)');
    expect(o.series[0].label.formatter({ data: { id: 'menu/mains/m1' } })).toBe(`m1 · ${rs(99)}`);
  });
});

describe('stream', () => {
  const series: ChartSeries[] = Array.from({ length: 10 }, (_, i) => ({
    key: `s${i}`,
    label: `S${i}`,
    tone: 1,
  }));
  const data: SeriesDatum[] = Array.from({ length: 6 }, (_, w) => ({
    id: `w${w}`,
    label: `W${w}`,
    values: Object.fromEntries(series.map((s, i) => [s.key, (10 - i) * 10])),
    display: {},
  }));

  it('keeps at most 8 bands, the rest are one "Other" with their sum', () => {
    const model = streamModel({ data, series });
    expect(model.bands).toHaveLength(8);
    const other = model.bands.at(-1);
    expect(other?.key).toBe(OTHER_ID);
    expect(other?.members?.map((s) => s.key)).toEqual(['s7', 's8', 's9']);
    expect(model.values.at(-1)).toEqual(Array(6).fill(30 + 20 + 10));
  });

  it('a single leftover stays itself; missing and negative figures are named', () => {
    const nine = streamModel({ data, series: series.slice(0, 9), max: 8, minShare: 0 });
    expect(nine.bands.some((b) => b.key === OTHER_ID)).toBe(true);
    const odd = [
      { ...data[0]!, values: { ...data[0]!.values, s1: null, s2: -4 } },
      ...data.slice(1),
    ];
    expect(streamLeftOut({ data: odd, series })).toEqual(['S1 (W0)', 'S2 (W0)']);
  });

  it('labels a regular stride of periods, never by collision', () => {
    const labels = Array.from({ length: 52 }, (_, i) => `Week ${i + 1}`);
    expect(streamStride(t, labels, 4000)).toBe(1);
    expect(streamStride(t, labels, 400)).toBeGreaterThan(1);
  });

  it('builds a theme river on a single value axis, one colour per band in order', () => {
    const model = streamModel({ data, series: series.slice(0, 3) });
    const o = streamOption(t, { model, data }, { width: 600, height: 280 }) as AnyOption;
    expect(o.series[0].type).toBe('themeRiver');
    expect(o.series[0].data).toHaveLength(3 * 6);
    expect(o.singleAxis.axisLabel.formatter(2)).toBe('W2');
    expect(o.color).toHaveLength(3);
    expect(
      streamOption(t, { model, data: data.slice(0, 1) }, { width: 600, height: 280 }).series,
    ).toEqual([]);
  });
});

describe('chord', () => {
  const nodes = Array.from({ length: 11 }, (_, i) => node(`o${i}`));
  const links = nodes.flatMap((a, i) =>
    nodes.filter((_, j) => j !== i && (i + j) % 3 === 0).map((b) => link(a.id, b.id, 100 - i * 5)),
  );

  it('keeps at most 8 places; the rest are one grey "Other" with what they sent and received', () => {
    const model = chordModel({ nodes, links, scale: INR });
    expect(model.places).toHaveLength(8);
    const other = model.places.at(-1);
    expect(other?.id).toBe(OTHER_ID);
    expect(other?.tone).toBe('muted');
    const sent = links.filter((l) => model.folded.has(l.source)).reduce((a, l) => a + l.value, 0);
    expect(other?.sent).toBe(sent);
    // No ribbon from "Other" to itself.
    expect(model.links.some((l) => l.source === l.target)).toBe(false);
  });

  it('fills ribbons with the colour of the place they leave', () => {
    const o = chordOption(t, {
      model: chordModel({
        nodes: nodes.slice(0, 3),
        links: [link('o0', 'o1', 5), link('o1', 'o0', 2)],
      }),
    }) as AnyOption;
    expect(o.series[0].type).toBe('chord');
    expect(o.series[0].lineStyle.color).toBe('source');
    expect(o.series[0].label.show).toBe(false);
  });
});

describe('network graph', () => {
  const dishes: NetworkNode[] = Array.from({ length: 12 }, (_, i) => ({
    id: `d${i}`,
    label: `Dish ${i}`,
    value: 100 - i * 5,
    group: i % 2 ? 'b' : 'a',
  }));
  const pairs = dishes.flatMap((a, i) =>
    dishes.filter((_, j) => j > i && (i + j) % 4 === 1).map((b) => link(a.id, b.id, 20 + i)),
  );

  it('treats links as undirected: A–B and B–A are one', () => {
    const model = networkModel({
      nodes: dishes.slice(0, 2),
      links: [link('d0', 'd1', 5), link('d1', 'd0', 3)],
    });
    expect(model.links).toHaveLength(1);
    expect(model.links[0]?.value).toBe(8);
  });

  it('keeps at most `max` nodes, the smallest fold into "Other"', () => {
    const model = networkModel({ nodes: dishes, links: pairs, max: 6 });
    expect(model.nodes).toHaveLength(6);
    expect(model.nodes.at(-1)?.members?.map((m) => m.id)).toEqual([
      'd5',
      'd6',
      'd7',
      'd8',
      'd9',
      'd10',
      'd11',
    ]);
  });

  it('the force layout is deterministic and leaves no two names touching', () => {
    const model = networkModel({ nodes: dishes, links: pairs });
    const size = { width: 640, height: 384 };
    const fit = fitNetwork(t, { model, layout: 'force' }, size);
    expect(fit.points).not.toBeNull();
    expect(collides(fit.points ?? [])).toBe(false);
    const again = fitNetwork(t, { model, layout: 'force' }, size);
    expect(again.points).toEqual(fit.points);
    const points = forceLayout({
      points: [
        { id: 'a', x: 0, y: 0, size: 10, w: 40 },
        { id: 'b', x: 0, y: 0, size: 10, w: 40 },
      ],
      links: [{ source: 'a', target: 'b', weight: 1 }],
      size,
    });
    for (const p of points) {
      expect(p.x).toBeGreaterThan(0);
      expect(p.y).toBeLessThan(size.height);
    }
  });

  it('a circle folds until every node has a line of arc; 1 px is 1 px in the force layout', () => {
    const many: NetworkNode[] = Array.from({ length: 40 }, (_, i) => ({
      id: `n${i}`,
      label: `N${i}`,
      value: 40 - i,
    }));
    const model = networkModel({
      nodes: many,
      links: many.slice(1).map((n) => link('n0', n.id, 5)),
    });
    const size = { width: 320, height: 320 };
    const fit = fitNetwork(t, { model }, size);
    expect(circleFits(fit.model.nodes, size, fit.room)).toBe(true);
    expect(fit.model.nodes.length).toBeLessThan(25);
    const force = networkOption(
      t,
      { model: networkModel({ nodes: dishes, links: pairs }), layout: 'force' },
      size,
    ) as AnyOption;
    const anchors = force.series[0].data.filter((d: AnyOption) => String(d.id).startsWith('__a'));
    expect(anchors.map((a: AnyOption) => [a.x, a.y])).toEqual([
      [0, 0],
      [320, 320],
    ]);
    expect(force.series[0].layout).toBe('none');
    expect(force.series[0].emphasis.focus).toBe('adjacency');
  });
});
