/**
 * The `SankeyChart` model and option (VIZ-4): flows from one set of nodes to
 * the next (sales channel → payment mode, HQ store → outlets), drawn by
 * ECharts' sankey with our own columns and folding, so it is readable by
 * construction:
 *
 * - **columns are ours**: a node's column is its longest path from a start;
 *   ends go to the last column. A link that would loop back is left out and
 *   said so (`cleanFlow`), so ECharts never meets a cycle;
 * - **every node is named beside it**: the first column's names on the
 *   left, the others' on the right, wrapped by words into the room the
 *   columns leave, with the figure on a line of its own when the node is
 *   tall enough;
 * - **nothing hides on collision**: ECharts scales every column by the same
 *   factor (the fullest column sets it), so each node's drawn height is known
 *   before drawing. A node too thin for a line of text, and every node past
 *   `maxPerColumn` (12, the dataviz limit), goes into its column's grey
 *   "Other" (named in its tooltip; the table names each), and the columns
 *   are measured again;
 * - flows take the colour of where they start (`linkColour: 'source'`, the
 *   first column's tones) or of where they end (`'target'`, the last
 *   column's); pending flows are hatched in that colour with a legend entry.
 *
 * Pure data (`test/chart-options-flow.test.ts`); draws with `flow`.
 */
import { m } from '@ocopus/i18n/messages';
import { tooltipHtml, type ChartSize, type ChartTheme, type TooltipRow } from '../engine/theme';
import { chartToneVar, type ChartTone } from '../tones';
import { touchTooltip } from './cartesian';
import {
  cleanFlow,
  linkName,
  nodeTotals,
  shareBySource,
  type CleanFlow,
  type CleanLink,
  type FlowLink,
  type FlowNode,
} from './flow';
import { wrapLabel } from './labels';
import { hasRoom, introMotion } from './shared';
import { OTHER_ID, scaleText } from './parts';
import type { ValueScale } from './scale';

/** Node bar width, the gap between nodes in a column, a line of label text, the padding above and below. */
export const NODE_W = 10;
export const NODE_GAP = 10;
export const LINE = 14;
const PAD = 8;
/** The dataviz limit: past this many nodes a column is unreadable. */
export const MAX_PER_COLUMN = 12;

export type LinkColour = 'source' | 'target';

/** A drawn node: a caller's node or a column's "Other". */
export interface SankeyNode {
  id: string;
  label: string;
  depth: number;
  /** Drawn size: the bigger of what comes in and what goes out. */
  value: number;
  display: string;
  /** null = a quiet neutral (not a colour-giving column, no tone given). */
  tone: ChartTone | null;
  /** Set on "Other": the caller's nodes it holds, biggest first. */
  members?: FlowNode[];
}

export interface SankeyModel {
  nodes: SankeyNode[];
  links: CleanLink[];
  /** The caller's flow, cleaned (the table and the note come from it). */
  flow: CleanFlow;
  /** A caller's node id → the "Other" it was drawn in. */
  folded: Map<string, string>;
  maxDepth: number;
}

export interface SankeyModelInput {
  nodes: readonly FlowNode[];
  links: readonly FlowLink[];
  scale?: ValueScale;
  maxPerColumn?: number;
  linkColour?: LinkColour;
  /** The chart box; without it only `maxPerColumn` folds. */
  size?: ChartSize;
}

const otherId = (depth: number) => `${OTHER_ID}:${depth}`;
export const isOtherNode = (id: string) => id.startsWith(OTHER_ID);

/** Longest path from a start for every node; ends (nothing going out) in the last column. */
export function sankeyDepths(nodes: readonly FlowNode[], links: readonly CleanLink[]) {
  const depth = new Map(nodes.map((n) => [n.id, 0]));
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  const next = new Map<string, string[]>();
  for (const l of links) {
    indeg.set(l.target, (indeg.get(l.target) ?? 0) + 1);
    next.set(l.source, [...(next.get(l.source) ?? []), l.target]);
  }
  const queue = nodes.filter((n) => !indeg.get(n.id)).map((n) => n.id);
  while (queue.length) {
    const id = queue.shift() ?? '';
    for (const to of next.get(id) ?? []) {
      depth.set(to, Math.max(depth.get(to) ?? 0, (depth.get(id) ?? 0) + 1));
      indeg.set(to, (indeg.get(to) ?? 0) - 1);
      if (!indeg.get(to)) queue.push(to);
    }
  }
  const max = Math.max(0, ...depth.values());
  for (const n of nodes) if (!next.has(n.id)) depth.set(n.id, max);
  return { depth, max };
}

/** The tone of a caller's node: its own, else its place in the colour-giving column (past 8: neutral). */
function nodeTone(n: FlowNode, place: number, colourColumn: boolean): ChartTone | null {
  if (n.tone) return n.tone;
  if (!colourColumn || place >= 8) return null;
  return (place + 1) as ChartTone;
}

interface Column {
  depth: number;
  nodes: SankeyNode[];
}

/** Each node's drawn size over `links`: the bigger of in and out. */
function sizesOf(links: readonly CleanLink[]): Map<string, number> {
  const { out, into } = nodeTotals(links);
  const ids = new Set([...out.keys(), ...into.keys()]);
  return new Map([...ids].map((id) => [id, Math.max(out.get(id) ?? 0, into.get(id) ?? 0)]));
}

/** The px per unit of figure ECharts will draw at: the fullest column sets it. */
export function sankeyScale(columns: readonly Column[], height: number): number {
  if (height <= 0) return Infinity;
  let k = Infinity;
  for (const c of columns) {
    const sum = c.nodes.reduce((a, n) => a + n.value, 0);
    if (sum > 0) k = Math.min(k, (height - (c.nodes.length - 1) * NODE_GAP) / sum);
  }
  return Math.max(0, k);
}

/** A node can carry a line of its name: its height plus the gap holds one line. */
const holdsLine = (n: SankeyNode, k: number) => n.value * k + NODE_GAP >= LINE;

/** The column's nodes that must join its "Other" this pass (empty when it fits). */
export function columnFolds(c: Column, k: number, max: number): Set<string> {
  const named = c.nodes.filter((n) => !isOtherNode(n.id)).sort((a, b) => a.value - b.value);
  const other = c.nodes.find((n) => isOtherNode(n.id));
  const fold = overLimit(named, { count: c.nodes.length, max, hasOther: !!other });
  named.filter((n) => !holdsLine(n, k)).forEach((n) => fold.add(n.id));
  const rest = named.filter((n) => !fold.has(n.id));
  if (needsCompany(fold, other, k) && rest.length > 1) fold.add(rest[0]?.id ?? '');
  const lone = fold.size === 1 && !other && rest.length === 0;
  return lone ? new Set() : fold;
}

/** The smallest named nodes past the column's limit ("Other" takes a place too). */
function overLimit(
  named: readonly SankeyNode[],
  o: { count: number; max: number; hasOther: boolean },
) {
  const over = o.count - o.max;
  if (over <= 0) return new Set<string>();
  return new Set(named.slice(0, over + (o.hasOther ? 0 : 1)).map((n) => n.id));
}

/** A lone tiny node, or a too-thin "Other": the next smallest must join, so "Other" grows. */
function needsCompany(
  fold: ReadonlySet<string>,
  other: SankeyNode | undefined,
  k: number,
): boolean {
  if (!other) return fold.size === 1;
  return fold.size === 0 && !holdsLine(other, k);
}

/** Re-points links at the "Other" their ends were drawn in, and adds them up. */
function relink(links: readonly CleanLink[], folded: ReadonlyMap<string, string>, fmt: Fmt) {
  const out = new Map<string, CleanLink>();
  for (const l of links) {
    const source = folded.get(l.source) ?? l.source;
    const target = folded.get(l.target) ?? l.target;
    const key = `${source}→${target}${l.pending ? '|p' : ''}`;
    const hit = out.get(key);
    if (hit) {
      hit.value += l.value;
      hit.members = [...hit.members, ...l.members];
      hit.display = fmt(hit.value);
    } else out.set(key, { ...l, source, target, key, members: [...l.members] });
  }
  return [...out.values()].sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
}

type Fmt = (v: number) => string;

interface FoldState {
  nodes: SankeyNode[];
  links: CleanLink[];
  folded: Map<string, string>;
}

/** Moves `ids` (all in one column) into that column's "Other". */
function foldInto(state: FoldState, depth: number, ids: ReadonlySet<string>, fmt: Fmt): FoldState {
  const id = otherId(depth);
  const moved = state.nodes.filter((n) => ids.has(n.id));
  const prev = state.nodes.find((n) => n.id === id);
  const own = (n: SankeyNode): FlowNode[] => n.members ?? [{ id: n.id, label: n.label }];
  const members: FlowNode[] = [...(prev?.members ?? []), ...moved.flatMap(own)];
  const folded = new Map(state.folded);
  for (const mem of members) folded.set(mem.id, id);
  for (const n of moved) folded.set(n.id, id);
  const links = relink(state.links, folded, fmt);
  const sizes = sizesOf(links);
  const other: SankeyNode = {
    id,
    label: m.ui_chart_other(),
    depth,
    value: sizes.get(id) ?? 0,
    display: fmt(sizes.get(id) ?? 0),
    tone: null,
    members: members.sort((a, b) => (sizes.get(b.id) ?? 0) - (sizes.get(a.id) ?? 0)),
  };
  const nodes = state.nodes.filter((n) => !ids.has(n.id) && n.id !== id);
  return { nodes: [...nodes, other], links, folded };
}

const columnsOf = (nodes: readonly SankeyNode[], max: number): Column[] =>
  Array.from({ length: max + 1 }, (_, depth) => ({
    depth,
    nodes: nodes.filter((n) => n.depth === depth),
  }));

/** Folds column by column until every node holds its name and no column is over the limit. */
function foldAll(state: FoldState, o: { max: number; maxDepth: number; height: number; fmt: Fmt }) {
  let s = state;
  for (let guard = 0; guard < 64; guard++) {
    const cols = columnsOf(s.nodes, o.maxDepth);
    const k = sankeyScale(cols, o.height);
    const pass = cols.map((c) => ({ c, fold: columnFolds(c, k, o.max) })).find((p) => p.fold.size);
    if (!pass) return s;
    s = foldInto(s, pass.c.depth, pass.fold, o.fmt);
  }
  return s;
}

/** The drawn nodes before folding: the caller's, with column, size and tone. */
function baseNodes(flow: CleanFlow, input: SankeyModelInput) {
  const { depth, max } = sankeyDepths(flow.nodes, flow.links);
  const sizes = sizesOf(flow.links);
  const fmt = scaleText(input.scale);
  const colourDepth = (input.linkColour ?? 'source') === 'source' ? 0 : max;
  const places = new Map<number, number>();
  const nodes: SankeyNode[] = flow.nodes.map((n) => {
    const d = depth.get(n.id) ?? 0;
    const place = places.get(d) ?? 0;
    places.set(d, place + 1);
    const value = sizes.get(n.id) ?? 0;
    return {
      id: n.id,
      label: n.label,
      depth: d,
      value,
      display: fmt(value),
      tone: nodeTone(n, place, d === colourDepth),
    };
  });
  return { nodes, max };
}

/** The drawn sankey: columns, "Other" per column by measured height, links added up. */
export function sankeyModel(input: SankeyModelInput): SankeyModel {
  const flow = cleanFlow({
    nodes: input.nodes,
    links: input.links,
    scale: input.scale,
    acyclic: true,
  });
  const { nodes, max } = baseNodes(flow, input);
  const height = input.size && input.size.height > 0 ? input.size.height - PAD * 2 : 0;
  const state = foldAll(
    { nodes, links: flow.links, folded: new Map() },
    {
      max: Math.max(2, input.maxPerColumn ?? MAX_PER_COLUMN),
      maxDepth: max,
      height,
      fmt: scaleText(input.scale),
    },
  );
  return { nodes: state.nodes, links: state.links, flow, folded: state.folded, maxDepth: max };
}

/** Room for labels: the outer columns' names sit outside the flow, the middle ones' between columns. */
export interface SankeyRoom {
  left: number;
  right: number;
  middle: number;
}

const widest = (t: ChartTheme, ns: readonly SankeyNode[]) =>
  Math.max(0, ...ns.map((n) => Math.max(t.textWidth(nameOf(n)), t.textWidth(n.display))));

/** The label room per side for a box `width` px wide: the outer columns take at most a quarter each. */
export function sankeyRoom(t: ChartTheme, model: SankeyModel, width: number): SankeyRoom {
  const w = width > 0 ? width : 480;
  const cap = Math.min(180, Math.max(72, Math.round(w * 0.24)));
  const left = Math.min(
    cap,
    widest(
      t,
      model.nodes.filter((n) => n.depth === 0),
    ),
  );
  const right = Math.min(
    cap,
    widest(
      t,
      model.nodes.filter((n) => n.depth === model.maxDepth),
    ),
  );
  const span = w - left - right - 12 - NODE_W;
  const middle = model.maxDepth > 1 ? Math.max(40, span / model.maxDepth - NODE_W - 12) : 0;
  return { left, right, middle };
}

/** A node's name, "Other · 3 items" for an "Other". */
function nameOf(n: SankeyNode): string {
  return n.members ? `${n.label} · ${m.ui_chart_item_count({ count: n.members.length })}` : n.label;
}

/** A node's label: its name in the lines its height allows (at most 2), then its figure when there is a line left. */
export function nodeText(t: ChartTheme, n: SankeyNode, o: { room: number; k: number }): string {
  const px = Number.isFinite(o.k) ? n.value * o.k : LINE * 3;
  const lines = Math.max(1, Math.floor((px + NODE_GAP) / LINE));
  const name = wrapLabel(t, { text: nameOf(n), room: o.room, lines: Math.min(2, lines) });
  if (lines <= name.length) return name.join('\n');
  const figure = wrapLabel(t, { text: n.display, room: o.room, lines: 1 });
  return [...name, ...figure].join('\n');
}

/** The resolved colour of a node: its tone, a neutral, or the quiet grey of "Other". */
export function nodeColour(t: ChartTheme, n: SankeyNode): string {
  if (n.members) return t.alpha(t.muted, 0.35);
  if (n.tone === null) return t.alpha(t.muted, 0.7);
  return t.color(chartToneVar(n.tone));
}

export interface SankeyOptionInput {
  model: SankeyModel;
  linkColour?: LinkColour;
  scale?: ValueScale;
  valueLabel?: string;
}

/** The item tooltip: a node's in and out (and what "Other" holds), a flow's figure and share of its start. */
function sankeyTooltip(t: ChartTheme, input: SankeyOptionInput) {
  const { model } = input;
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  const fmt = scaleText(input.scale);
  const { out, into } = nodeTotals(model.links);
  const shares = shareBySource(model.links);
  const valueLabel = input.valueLabel ?? m.ui_chart_value();
  const swatch = (n: SankeyNode | undefined) => (n ? nodeColour(t, n) : t.muted);
  const nodeRows = (n: SankeyNode): TooltipRow[] => {
    const rows: TooltipRow[] = [];
    if (into.get(n.id))
      rows.push({
        label: m.ui_chart_flow_in(),
        value: fmt(into.get(n.id) ?? 0),
        swatch: swatch(n),
      });
    if (out.get(n.id))
      rows.push({
        label: m.ui_chart_flow_out(),
        value: fmt(out.get(n.id) ?? 0),
        swatch: swatch(n),
      });
    return [
      ...rows,
      ...memberRows(
        t,
        (n.members ?? []).map((x) => x.label),
      ),
    ];
  };
  const linkRows = (l: CleanLink): TooltipRow[] => {
    const src = byId.get(l.source);
    return [
      { label: valueLabel, value: l.display, swatch: swatch(src), hatched: !!l.pending },
      {
        label: m.ui_chart_share(),
        value: m.ui_chart_share_of({ pct: shares.get(l.key) ?? '', label: src?.label ?? '' }),
        swatch: swatch(src),
      },
      ...(l.members.length > 1
        ? memberRows(
            t,
            l.members.map((x) => linkName(model.flow.byId, x)),
          )
        : []),
    ];
  };
  const formatter = (p: unknown) => {
    const { dataType, data } = p as { dataType?: string; data?: { id?: string; name?: string } };
    if (dataType === 'edge') {
      const l = model.links.find((x) => x.key === data?.id);
      return l ? tooltipHtml(linkName(byId, l), linkRows(l)) : '';
    }
    const n = byId.get(data?.name ?? '');
    return n ? tooltipHtml(nameOf(n), nodeRows(n)) : '';
  };
  return { ...touchTooltip(t), trigger: 'item' as const, formatter };
}

/** Up to 4 names and "+N more", quiet rows under a tooltip. */
export function memberRows(t: ChartTheme, names: readonly string[]): TooltipRow[] {
  const rows: TooltipRow[] = names
    .slice(0, 4)
    .map((label) => ({ label, value: '', swatch: t.alpha(t.muted, 0.25) }));
  if (names.length > 4)
    rows.push({
      label: m.ui_chart_more({ count: names.length - 4 }),
      value: '',
      swatch: 'transparent',
    });
  return rows;
}

/** A flow's fill: its colour-giving end's colour, light; hatched when pending. */
function linkFill(t: ChartTheme, l: CleanLink, ends: { from?: SankeyNode; to?: SankeyNode }) {
  const toned = (n?: SankeyNode) => (n && n.tone !== null && !n.members ? n : undefined);
  const n = toned(ends.from) ?? toned(ends.to);
  const base = n ? nodeColour(t, n) : t.muted;
  return l.pending ? t.hatch(base, { base: 0.1, stripe: 0.45 }) : t.alpha(base, 0.3);
}

/** Which end colours a flow: the one the caller chose, falling back to the other when it is neutral. */
function colourEnds(byId: Map<string, SankeyNode>, l: CleanLink, by: LinkColour) {
  const from = byId.get(l.source);
  const to = byId.get(l.target);
  return by === 'source' ? { from, to } : { from: to, to: from };
}

/** The label room of a node's column: the outer columns' sides, else between columns. */
function labelRoomOf(n: SankeyNode, room: SankeyRoom, maxDepth: number): number {
  if (n.depth === 0) return room.left;
  return n.depth === maxDepth ? room.right : room.middle;
}

export function sankeyOption(t: ChartTheme, input: SankeyOptionInput, size: ChartSize) {
  const { model } = input;
  if (!hasRoom(size) || !model.links.length) return { series: [] };
  const room = sankeyRoom(t, model, size.width);
  const k = sankeyScale(columnsOf(model.nodes, model.maxDepth), size.height - PAD * 2);
  const roomOf = (n: SankeyNode) => labelRoomOf(n, room, model.maxDepth);
  const texts = new Map(model.nodes.map((n) => [n.id, nodeText(t, n, { room: roomOf(n), k })]));
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  return {
    ...introMotion(t),
    tooltip: sankeyTooltip(t, input),
    series: [
      {
        type: 'sankey',
        left: room.left + 6,
        right: room.right + 6,
        top: PAD,
        bottom: PAD,
        nodeWidth: NODE_W,
        nodeGap: NODE_GAP,
        nodeAlign: 'justify',
        layoutIterations: 32,
        draggable: false,
        label: {
          color: t.foreground,
          fontSize: 12,
          fontFamily: t.font,
          lineHeight: LINE,
          distance: 6,
          textBorderColor: t.background,
          textBorderWidth: 3,
          formatter: (p: { name?: string }) => texts.get(p.name ?? '') ?? '',
        },
        itemStyle: { borderWidth: 0, borderRadius: 2 },
        lineStyle: { curveness: 0.5, opacity: 1 },
        emphasis: { focus: 'adjacency', lineStyle: { opacity: 1 } },
        data: model.nodes.map((n) => ({
          name: n.id,
          depth: n.depth,
          itemStyle: { color: nodeColour(t, n) },
          label: { position: n.depth === 0 && model.maxDepth > 0 ? 'left' : 'right' },
        })),
        links: model.links.map((l) => ({
          id: l.key,
          source: l.source,
          target: l.target,
          value: l.value,
          lineStyle: { color: linkFill(t, l, colourEnds(byId, l, input.linkColour ?? 'source')) },
        })),
      },
    ],
  };
}
