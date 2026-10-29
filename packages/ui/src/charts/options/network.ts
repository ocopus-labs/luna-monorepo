/**
 * The `NetworkGraph` model, layout and option (VIZ-4): things linked by how
 * often they go together (dishes ordered together, items bought in the
 * same bill). Links are undirected. Readable by construction:
 *
 * - **at most `max` nodes** (24), the biggest by their figure (else by what
 *   their links add up to); the rest are one grey "Other";
 * - `circular` (default): ECharts' circle in group order, names along the
 *   radius; nodes fold into "Other" until every node has a line of arc;
 * - `force`: **our own** deterministic layout (a seeded spring model, the
 *   same picture every time, no animation), then every name's box is
 *   measured and pushed apart; if two still touch, the smallest node folds
 *   into "Other" and the graph is laid out again. Nothing hides on collision;
 * - a node's dot is area-true to its figure, coloured by its group (named
 *   in the legend); a link's width follows its figure; hovering or tapping a
 *   node lights it and its neighbours.
 *
 * Pure data (`test/chart-options-flow.test.ts`); draws with `flow` (graph).
 */
import { m } from '@ocopus/i18n/messages';
import { tooltipHtml, type ChartSize, type ChartTheme, type TooltipRow } from '../engine/theme';
import { chartToneVar, type ChartTone } from '../tones';
import { touchTooltip } from './cartesian';
import { cleanFlow, nodeTotals, type CleanFlow, type CleanLink, type FlowLink } from './flow';
import { wrapLabel } from './labels';
import { hasRoom, introMotion } from './shared';
import { OTHER_ID, scaleText, validPart } from './parts';
import type { ValueScale } from './scale';

export const MAX_NODES = 24;
const LINE = 14;

export interface NetworkNode {
  id: string;
  label: string;
  /** Its own figure (orders of the dish); default: what its links add up to. */
  value?: number;
  display?: string;
  /** A group id from `groups` (its tone and legend entry). */
  group?: string;
}

export interface NetworkGroup {
  id: string;
  label: string;
  tone?: ChartTone;
}

export type NetworkLayout = 'circular' | 'force';

/** A drawn node: a caller's, or "Other". */
export interface GraphNode {
  id: string;
  label: string;
  weight: number;
  display: string;
  tone: ChartTone;
  group?: string;
  /** Its group's place in the caller's list (the circle's order); "Other" last. */
  groupAt: number;
  members?: NetworkNode[];
}

export interface NetworkModel {
  nodes: GraphNode[];
  links: CleanLink[];
  flow: CleanFlow;
}

export interface NetworkModelInput {
  nodes: readonly NetworkNode[];
  links: readonly FlowLink[];
  groups?: readonly NetworkGroup[];
  scale?: ValueScale;
  max?: number;
}

/** Links undirected: each pair one way round (the caller's node order), so A–B and B–A add up. */
function undirected(nodes: readonly NetworkNode[], links: readonly FlowLink[]): FlowLink[] {
  const at = new Map(nodes.map((n, i) => [n.id, i]));
  return links.map((l) =>
    (at.get(l.source) ?? 0) > (at.get(l.target) ?? 0)
      ? { ...l, source: l.target, target: l.source }
      : l,
  );
}

/** The tone of a group: its own, else its place in the list; no group: chart-1. */
function groupTone(groups: readonly NetworkGroup[], id: string | undefined): ChartTone {
  const i = groups.findIndex((g) => g.id === id);
  if (i < 0) return 1;
  return groups[i]?.tone ?? (((i % 8) + 1) as ChartTone);
}

/** A group's place in the list (no group: after the groups). */
function groupAt(groups: readonly NetworkGroup[], id: string | undefined): number {
  const i = groups.findIndex((g) => g.id === id);
  return i < 0 ? groups.length : i;
}

/** Every node with its weight, biggest first. */
function weighted(flow: CleanFlow, input: NetworkModelInput): GraphNode[] {
  const { out, into } = nodeTotals(flow.links);
  const fmt = scaleText(input.scale);
  const own = new Map(input.nodes.map((n) => [n.id, n]));
  return flow.nodes
    .map((f) => {
      const n = own.get(f.id) as NetworkNode;
      const linked = (out.get(n.id) ?? 0) + (into.get(n.id) ?? 0);
      const weight = validPart(n.value) ? n.value : linked;
      const display = validPart(n.value) ? (n.display ?? fmt(n.value)) : fmt(linked);
      return {
        id: n.id,
        label: n.label,
        weight,
        display,
        tone: groupTone(input.groups ?? [], n.group),
        groupAt: groupAt(input.groups ?? [], n.group),
        group: n.group,
      };
    })
    .sort((a, b) => b.weight - a.weight || a.label.localeCompare(b.label));
}

/** Folds the smallest named nodes into "Other" so at most `keep` named nodes stay. */
export function foldNetwork(
  model: NetworkModel,
  keep: number,
  fmt: (v: number) => string,
): NetworkModel {
  const named = model.nodes.filter((n) => !n.members);
  if (named.length <= keep) return model;
  const prev = model.nodes.find((n) => n.members);
  const moved = named.slice(Math.max(1, keep));
  const members = [
    ...(prev?.members ?? []),
    ...moved.map((n) => ({ id: n.id, label: n.label, value: n.weight, display: n.display })),
  ];
  const gone = new Set(members.map((x) => x.id));
  const weight = members.reduce((a, x) => a + (x.value ?? 0), 0);
  const other: GraphNode = {
    id: OTHER_ID,
    label: m.ui_chart_other(),
    weight,
    display: fmt(weight),
    tone: 'muted',
    groupAt: Number.MAX_SAFE_INTEGER,
    members,
  };
  const at = (id: string) => (gone.has(id) ? OTHER_ID : id);
  const links = new Map<string, CleanLink>();
  for (const l of model.links) {
    const source = at(l.source);
    const target = at(l.target);
    if (source === target) continue;
    const key = `${source}→${target}`;
    const hit = links.get(key);
    if (hit) {
      hit.value += l.value;
      hit.display = fmt(hit.value);
      hit.members = [...hit.members, ...l.members];
    } else links.set(key, { ...l, source, target, key, members: [...l.members] });
  }
  return {
    ...model,
    nodes: [...named.filter((n) => !gone.has(n.id)), other],
    links: [...links.values()],
  };
}

/** The drawn graph before any measured folding: at most `max` nodes. */
export function networkModel(input: NetworkModelInput): NetworkModel {
  const flow = cleanFlow({
    nodes: input.nodes,
    links: undirected(input.nodes, input.links),
    scale: input.scale,
  });
  const model = { nodes: weighted(flow, input), links: flow.links, flow };
  const max = Math.max(2, Math.round(input.max ?? MAX_NODES));
  return model.nodes.length > max ? foldNetwork(model, max - 1, scaleText(input.scale)) : model;
}

/** A dot's px size: area-true to its weight, 8 to 24 px. */
export function dotSize(weight: number, max: number): number {
  return max > 0 ? Math.round(8 + 16 * Math.sqrt(Math.max(0, weight) / max)) : 8;
}

/** "Other · 3 items" for "Other". */
export function graphName(n: GraphNode): string {
  return n.members ? `${n.label} · ${m.ui_chart_item_count({ count: n.members.length })}` : n.label;
}

/** A point of the force layout, in px of the chart box. */
export interface Placed {
  id: string;
  x: number;
  y: number;
  size: number;
  /** The label's width (px) on the right of the dot. */
  w: number;
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const boxOf = (p: Placed): Box => ({
  x0: p.x - p.size / 2 - 2,
  y0: p.y - 9,
  x1: p.x + p.size / 2 + 6 + p.w,
  y1: p.y + 9,
});
const overlap = (a: Box, b: Box) =>
  Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0 &&
  Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0;

/** Whether any two dots-with-names touch. */
export function collides(points: readonly Placed[]): boolean {
  const boxes = points.map(boxOf);
  return boxes.some((a, i) => boxes.some((b, j) => j > i && overlap(a, b)));
}

interface ForceInput {
  points: Placed[];
  links: readonly { source: string; target: string; weight: number }[];
  size: ChartSize;
}

function clamp(p: Placed, size: ChartSize) {
  p.x = Math.min(
    Math.max(p.x, p.size / 2 + 4),
    Math.max(p.size / 2 + 4, size.width - p.w - p.size / 2 - 10),
  );
  p.y = Math.min(Math.max(p.y, 12), size.height - 12);
}

/** One step of the spring model: every pair repels, links pull, a little gravity to the centre. */
function forceStep(f: ForceInput, k: number, temp: number) {
  const { points, size } = f;
  const at = new Map(points.map((p) => [p.id, p]));
  const dx = points.map(() => 0);
  const dy = points.map(() => 0);
  const index = new Map(points.map((p, i) => [p.id, i]));
  points.forEach((a, i) => {
    points.forEach((b, j) => {
      if (j <= i) return;
      const vx = a.x - b.x;
      const vy = a.y - b.y;
      const d = Math.max(1, Math.hypot(vx, vy));
      const push = (k * k) / d;
      dx[i]! += (vx / d) * push;
      dy[i]! += (vy / d) * push;
      dx[j]! -= (vx / d) * push;
      dy[j]! -= (vy / d) * push;
    });
  });
  for (const l of f.links) {
    const a = at.get(l.source);
    const b = at.get(l.target);
    if (!a || !b) continue;
    const vx = a.x - b.x;
    const vy = a.y - b.y;
    const d = Math.max(1, Math.hypot(vx, vy));
    const pull = ((d * d) / k) * l.weight;
    const i = index.get(a.id) ?? 0;
    const j = index.get(b.id) ?? 0;
    dx[i]! -= (vx / d) * pull;
    dy[i]! -= (vy / d) * pull;
    dx[j]! += (vx / d) * pull;
    dy[j]! += (vy / d) * pull;
  }
  points.forEach((p, i) => {
    const gx = (size.width / 2 - p.x) * 0.05 * k;
    const gy = (size.height / 2 - p.y) * 0.05 * k;
    const vx = (dx[i] ?? 0) + gx;
    const vy = (dy[i] ?? 0) + gy;
    const d = Math.max(1e-6, Math.hypot(vx, vy));
    p.x += (vx / d) * Math.min(d, temp);
    p.y += (vy / d) * Math.min(d, temp);
    clamp(p, size);
  });
}

/** Pushes touching name boxes apart, mostly up and down (names read across). */
function separate(points: Placed[], size: ChartSize) {
  for (let pass = 0; pass < 120; pass++) {
    let moved = false;
    points.forEach((a, i) => {
      points.forEach((b, j) => {
        if (j <= i) return;
        const A = boxOf(a);
        const B = boxOf(b);
        if (!overlap(A, B)) return;
        const oy = Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0);
        const sign = a.y <= b.y ? -1 : 1;
        a.y += (sign * (oy + 1)) / 2;
        b.y -= (sign * (oy + 1)) / 2;
        clamp(a, size);
        clamp(b, size);
        moved = true;
      });
    });
    if (!moved) return;
  }
}

/**
 * The force layout: seeded on a circle in the model's order (so the same
 * data gives the same picture), 300 cooling steps of the spring model, then
 * the names pushed apart. Deterministic, no randomness.
 */
export function forceLayout(f: ForceInput): Placed[] {
  const points = f.points.map((p, i, all) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, all.length);
    const r = Math.min(f.size.width, f.size.height) * 0.3;
    return { ...p, x: f.size.width / 2 + r * Math.cos(a), y: f.size.height / 2 + r * Math.sin(a) };
  });
  const k = Math.sqrt((f.size.width * f.size.height) / Math.max(1, points.length)) * 0.6;
  const steps = 300;
  for (let s = 0; s < steps; s++) forceStep({ ...f, points }, k, (k / 2) * (1 - s / steps) + 0.5);
  separate(points, f.size);
  return points;
}

export interface NetworkOptionInput {
  model: NetworkModel;
  layout?: NetworkLayout;
  scale?: ValueScale;
  valueLabel?: string;
}

/** The label room: a fifth of the box at most (one line, cut with "…"; the full name is in the tooltip and table). */
export function labelRoom(t: ChartTheme, nodes: readonly GraphNode[], size: ChartSize): number {
  const cap = Math.min(150, Math.round(Math.min(size.width, size.height) * 0.3));
  return Math.min(cap, Math.max(0, ...nodes.map((n) => t.textWidth(graphName(n)))));
}

/** Whether the circle gives every node a line of arc (spacing follows the dots' sizes). */
export function circleFits(nodes: readonly GraphNode[], size: ChartSize, room: number): boolean {
  const r = Math.min(size.width, size.height) / 2 - room - 10;
  if (r <= 0) return false;
  const max = Math.max(0, ...nodes.map((n) => n.weight));
  const sizes = nodes.map((n) => dotSize(n.weight, max));
  const total = sizes.reduce((a, b) => a + b, 0);
  return sizes.every((s) => (2 * Math.PI * r * s) / total >= LINE + 2);
}

/** The force layout's points for a model, with each name's width. */
function placeAll(t: ChartTheme, model: NetworkModel, size: ChartSize, room: number): Placed[] {
  const max = Math.max(0, ...model.nodes.map((n) => n.weight));
  const top = Math.max(0, ...model.links.map((l) => l.value));
  return forceLayout({
    points: model.nodes.map((n) => ({
      id: n.id,
      x: 0,
      y: 0,
      size: dotSize(n.weight, max),
      w: Math.min(room, t.textWidth(graphName(n))),
    })),
    links: model.links.map((l) => ({
      source: l.source,
      target: l.target,
      weight: 0.4 + (0.6 * l.value) / (top || 1),
    })),
    size,
  });
}

/**
 * The model that fits the box: fold the smallest node into "Other" until
 * every node has its line of arc (circle) or no two names touch (force).
 */
export function fitNetwork(t: ChartTheme, input: NetworkOptionInput, size: ChartSize) {
  const fmt = scaleText(input.scale);
  let model = input.model;
  for (let guard = 0; guard < 64; guard++) {
    const room = labelRoom(t, model.nodes, size);
    if (input.layout === 'force') {
      const points = placeAll(t, model, size, room);
      if (!collides(points) || model.nodes.length <= 2) return { model, room, points };
    } else if (circleFits(model.nodes, size, room) || model.nodes.length <= 2)
      return { model, room, points: null };
    model = foldNetwork(model, model.nodes.filter((n) => !n.members).length - 1, fmt);
  }
  return { model, room: labelRoom(t, model.nodes, size), points: null };
}

export function graphColour(t: ChartTheme, n: GraphNode | undefined): string {
  if (!n) return t.muted;
  return n.members ? t.alpha(t.muted, 0.45) : t.color(chartToneVar(n.tone));
}

/** Neighbours of a node, biggest link first: "Raita 182". */
export function neighbours(model: NetworkModel, id: string): { label: string; display: string }[] {
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  return model.links
    .filter((l) => l.source === id || l.target === id)
    .sort((a, b) => b.value - a.value)
    .map((l) => ({
      label: byId.get(l.source === id ? l.target : l.source)?.label ?? '',
      display: l.display,
    }));
}

function networkTooltip(t: ChartTheme, model: NetworkModel, valueLabel: string) {
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  const nodeRows = (n: GraphNode): TooltipRow[] => {
    const near = neighbours(model, n.id);
    const rows: TooltipRow[] = [{ label: valueLabel, value: n.display, swatch: graphColour(t, n) }];
    rows.push(
      ...near
        .slice(0, 4)
        .map((x) => ({ label: x.label, value: x.display, swatch: t.alpha(t.muted, 0.35) })),
    );
    if (near.length > 4)
      rows.push({
        label: m.ui_chart_more({ count: near.length - 4 }),
        value: '',
        swatch: 'transparent',
      });
    return rows;
  };
  const formatter = (q: unknown) => {
    const { dataType, data } = q as {
      dataType?: string;
      data?: { id?: string; source?: string; target?: string };
    };
    if (dataType === 'edge') {
      const l = model.links.find((x) => x.key === data?.id);
      if (!l) return '';
      const title = `${byId.get(l.source)?.label ?? ''} – ${byId.get(l.target)?.label ?? ''}`;
      return tooltipHtml(title, [
        { label: valueLabel, value: l.display, swatch: t.alpha(t.muted, 0.6) },
      ]);
    }
    const n = byId.get(data?.id ?? '');
    return n ? tooltipHtml(graphName(n), nodeRows(n)) : '';
  };
  return { ...touchTooltip(t), trigger: 'item' as const, formatter };
}

/** The ECharts node items: placed by us (force, plus two invisible corner anchors so 1 px = 1 px) or by the circle. */
function graphNodes(t: ChartTheme, fit: ReturnType<typeof fitNetwork>, size: ChartSize) {
  const max = Math.max(0, ...fit.model.nodes.map((n) => n.weight));
  const at = new Map((fit.points ?? []).map((p) => [p.id, p]));
  // The circle goes round in group order, biggest first in each; "Other" last.
  const order = fit.points
    ? fit.model.nodes
    : [...fit.model.nodes].sort((a, b) => a.groupAt - b.groupAt || b.weight - a.weight);
  const items: object[] = order.map((n) => ({
    id: n.id,
    name: n.id,
    symbolSize: dotSize(n.weight, max),
    itemStyle: { color: graphColour(t, n), borderColor: t.background, borderWidth: 1 },
    ...(fit.points ? { x: at.get(n.id)?.x ?? 0, y: at.get(n.id)?.y ?? 0 } : {}),
  }));
  if (!fit.points) return items;
  const anchor = (id: string, x: number, y: number) => ({
    id,
    name: id,
    x,
    y,
    symbolSize: 0,
    label: { show: false },
    tooltip: { show: false },
    emphasis: { disabled: true },
  });
  return [...items, anchor('__a0', 0, 0), anchor('__a1', size.width, size.height)];
}

/** The series box: inset by the label ring (circle), or the whole box (force, 1 px = 1 px). */
function seriesBox(inset: number) {
  return { left: inset, right: inset, top: inset, bottom: inset };
}

export function networkOption(t: ChartTheme, input: NetworkOptionInput, size: ChartSize) {
  if (!hasRoom(size) || !input.model.nodes.length) return { series: [] };
  const fit = fitNetwork(t, input, size);
  const texts = new Map(
    fit.model.nodes.map((n) => [
      n.id,
      wrapLabel(t, { text: graphName(n), room: fit.room, lines: 1 })[0] ?? '',
    ]),
  );
  const top = Math.max(0, ...fit.model.links.map((l) => l.value));
  const circle = !fit.points;
  return {
    ...introMotion(t),
    tooltip: networkTooltip(t, fit.model, input.valueLabel ?? m.ui_chart_value()),
    series: [
      {
        type: 'graph',
        layout: circle ? 'circular' : 'none',
        circular: { rotateLabel: true },
        ...seriesBox(circle ? fit.room + 10 : 0),
        roam: false,
        draggable: false,
        label: {
          show: true,
          position: 'right',
          color: t.foreground,
          fontSize: 12,
          fontFamily: t.font,
          distance: 4,
          formatter: (p: { data?: { id?: string } }) => texts.get(p.data?.id ?? '') ?? '',
        },
        lineStyle: { color: t.alpha(t.muted, 0.4), curveness: circle ? 0.25 : 0, opacity: 1 },
        emphasis: { focus: 'adjacency', lineStyle: { color: t.alpha(t.foreground, 0.55) } },
        data: graphNodes(t, fit, size),
        links: fit.model.links.map((l) => ({
          id: l.key,
          source: l.source,
          target: l.target,
          value: l.value,
          lineStyle: { width: top ? 1 + (4 * l.value) / top : 1 },
        })),
      },
    ],
  };
}
