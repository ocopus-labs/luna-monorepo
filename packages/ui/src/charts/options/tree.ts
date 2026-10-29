/**
 * The `TreeChart` model and option (VIZ-4): a hierarchy drawn as a tree
 * (menu → section → category → item, an outlet group, a chart of
 * accounts), by ECharts' tree with our own folding and box size, so it is
 * readable by construction:
 *
 * - **at most `maxChildren` children** per node (10): the rest are one grey
 *   "+12 more" node, named in its tooltip; the table lists every node;
 * - **the box grows with the tree** (`horizontal`): ECharts spaces leaves
 *   evenly (cousins twice as far apart as siblings), so the height is set
 *   from that count (`treeHeight`) and no two names can touch;
 * - in a `radial` tree, which can't grow, children fold further until every
 *   leaf has a line of arc at the circle's edge;
 * - every node is named beside it: leaves on the right with their figure,
 *   inner nodes on the left of their dot, wrapped by words into the room
 *   between levels; the full name is in the tooltip and the table;
 * - lime marks only what matters (`highlight`, with its legend words);
 *   a node whose figure is missing or below zero is drawn without one and
 *   named under the chart.
 *
 * Pure data (`test/chart-options-flow.test.ts`); draws with `hierarchy`.
 */
import { m } from '@ocopus/i18n/messages';
import { tooltipHtml, type ChartSize, type ChartTheme, type TooltipRow } from '../engine/theme';
import { chartToneVar, type ChartTone } from '../tones';
import { touchTooltip } from './cartesian';
import { wrapLabel } from './labels';
import { hasRoom, introMotion } from './shared';
import { validPart } from './parts';
import { memberRows } from './sankey';

/** One node of the caller's tree. */
export interface TreeDatum {
  id: string;
  label: string;
  /** Its figure (optional: a tree can be structure only). */
  value?: number;
  /** Preformatted ("₹62,400", "18 items"). */
  display?: string;
  children?: readonly TreeDatum[];
}

export type TreeLayout = 'horizontal' | 'radial';

/** A drawn node: the caller's, or a grey "+N more" holding the rest of its siblings. */
export interface TreeNode {
  /** Path id (`menu/mains/biryani`), unique however the caller named things. */
  id: string;
  label: string;
  display?: string;
  depth: number;
  children: TreeNode[];
  /** Set on "+N more": the siblings it stands for. */
  members?: TreeDatum[];
  highlight: boolean;
}

export interface TreeModel {
  root: TreeNode;
  /** Deepest level (the root is 0). */
  depth: number;
  /** Vertical slots ECharts gives the leaves (siblings 1 apart, cousins 2). */
  units: number;
  leaves: number;
}

export interface TreeModelInput {
  root: TreeDatum;
  maxChildren?: number;
  highlight?: readonly string[];
}

export const MAX_CHILDREN = 10;
/** Px per leaf slot in a horizontal tree (a 12 px line with air). */
export const ROW = 22;
const LINE = 14;
const MORE_ID = '__more';

const hasFigure = (d: TreeDatum) => d.value === undefined || validPart(d.value);
const sortKey = (d: TreeDatum) => (validPart(d.value) ? d.value : -1);

/** Children biggest first when every one has a figure, else in the caller's order. */
function ordered(children: readonly TreeDatum[]): TreeDatum[] {
  const valued = children.every((c) => validPart(c.value));
  return valued ? [...children].sort((a, b) => sortKey(b) - sortKey(a)) : [...children];
}

interface BuildContext {
  max: number;
  highlight: ReadonlySet<string>;
}

function build(d: TreeDatum, path: string, depth: number, ctx: BuildContext): TreeNode {
  const id = path ? `${path}/${d.id}` : d.id;
  const kids = ordered(d.children ?? []);
  const shown = kids.length > ctx.max ? kids.slice(0, ctx.max - 1) : kids;
  const rest = kids.slice(shown.length);
  const children = shown.map((c) => build(c, id, depth + 1, ctx));
  if (rest.length)
    children.push({
      id: `${id}/${MORE_ID}`,
      label: m.ui_chart_more({ count: rest.length }),
      depth: depth + 1,
      children: [],
      members: rest,
      highlight: false,
    });
  return {
    id,
    label: d.label,
    display: hasFigure(d) ? d.display : undefined,
    depth,
    children,
    highlight: ctx.highlight.has(d.id),
  };
}

/** The leaves in drawing order, each with its parent. */
function leavesOf(
  n: TreeNode,
  parent: TreeNode | null = null,
  out: { n: TreeNode; p: TreeNode | null }[] = [],
) {
  if (!n.children.length) out.push({ n, p: parent });
  for (const c of n.children) leavesOf(c, n, out);
  return out;
}

/** ECharts' slots: siblings one apart, leaves of different parents two apart. */
export function treeUnits(root: TreeNode): number {
  const leaves = leavesOf(root);
  let units = 1;
  for (let i = 1; i < leaves.length; i++) units += leaves[i]?.p === leaves[i - 1]?.p ? 1 : 2;
  return units;
}

const depthOf = (n: TreeNode): number => Math.max(n.depth, ...n.children.map(depthOf));

/** The drawn tree: children folded past `maxChildren`, path ids, depth and leaf slots. */
export function treeModel(input: TreeModelInput): TreeModel {
  const max = Math.max(2, Math.round(input.maxChildren ?? MAX_CHILDREN));
  const root = build(input.root, '', 0, { max, highlight: new Set(input.highlight ?? []) });
  return { root, depth: depthOf(root), units: treeUnits(root), leaves: leavesOf(root).length };
}

/** The px height a horizontal tree needs so no two leaf names touch (at least `min`). */
export function treeHeight(model: TreeModel, min = 224): number {
  return Math.max(min, model.units * ROW + 16);
}

/**
 * A radial tree that fits its box: children fold further (10, 9, … 2)
 * until each leaf slot has a line of arc at the edge of the circle.
 */
export function radialTreeModel(
  input: TreeModelInput,
  size: ChartSize,
  labelRoom: number,
): TreeModel {
  const r = Math.max(24, Math.min(size.width, size.height) / 2 - labelRoom - 8);
  const fits = (mdl: TreeModel) => mdl.units * (LINE + 2) <= 2 * Math.PI * r;
  let max = Math.max(2, Math.round(input.maxChildren ?? MAX_CHILDREN));
  let model = treeModel({ ...input, maxChildren: max });
  while (!fits(model) && max > 2) {
    max -= 1;
    model = treeModel({ ...input, maxChildren: max });
  }
  return model;
}

/** Nodes whose figure is missing or below zero (drawn without one). */
export function treeNoFigure(root: TreeDatum): TreeDatum[] {
  const own = hasFigure(root) ? [] : [root];
  return [...own, ...(root.children ?? []).flatMap(treeNoFigure)];
}

/** A row of the text equivalent: every caller node, depth first, with the path above it. */
export interface TreeRow {
  id: string;
  label: string;
  /** "Menu › Mains" ("" for the root). */
  under: string;
  display: string;
  depth: number;
}

/** Every node, whatever was folded, depth first in drawing order. */
export function treeRows(root: TreeDatum): TreeRow[] {
  const out: TreeRow[] = [];
  const walk = (d: TreeDatum, path: string[], id: string, depth: number) => {
    out.push({
      id,
      label: d.label,
      under: path.join(' › '),
      display: hasFigure(d) ? (d.display ?? '') : '',
      depth,
    });
    for (const c of ordered(d.children ?? []))
      walk(c, [...path, d.label], `${id}/${c.id}`, depth + 1);
  };
  walk(root, [], root.id, 0);
  return out;
}

/** Room for names: the leaves' column on the right, the root's on the left, and between levels. */
export interface TreeRoom {
  left: number;
  right: number;
  between: number;
}

const nameOf = (n: TreeNode) => (n.display ? `${n.label} · ${n.display}` : n.label);

function allNodes(n: TreeNode): TreeNode[] {
  return [n, ...n.children.flatMap(allNodes)];
}

/** Label room in a horizontal tree `width` px wide: leaves take at most a third, the root at most a fifth. */
export function treeRoom(t: ChartTheme, model: TreeModel, width: number): TreeRoom {
  const w = width > 0 ? width : 640;
  const leaves = allNodes(model.root).filter((n) => !n.children.length);
  const right = Math.min(
    Math.round(w * 0.34),
    240,
    Math.max(0, ...leaves.map((n) => t.textWidth(nameOf(n)))),
  );
  const left = model.depth ? Math.min(Math.round(w * 0.2), 140, t.textWidth(model.root.label)) : 0;
  const between = model.depth > 1 ? (w - left - right - 24) / model.depth - 16 : Infinity;
  return { left, right, between: Math.max(40, between) };
}

/** A node's label in the room it has: a leaf on one line (name · figure), an inner node on up to two. */
export function treeText(t: ChartTheme, n: TreeNode, room: number): string {
  if (!n.children.length) return wrapLabel(t, { text: nameOf(n), room, lines: 1 }).join('\n');
  return wrapLabel(t, { text: n.label, room, lines: 2 }).join('\n');
}

export interface TreeOptionInput {
  model: TreeModel;
  layout?: TreeLayout;
  tone?: ChartTone;
  valueLabel?: string;
}

/** The dot's colour: lime when highlighted, a quiet grey for "+N more", else the tree's tone. */
function dotColour(t: ChartTheme, n: TreeNode, tone: ChartTone) {
  if (n.highlight) return t.color('var(--primary)');
  if (n.members) return t.alpha(t.muted, 0.4);
  return t.color(chartToneVar(tone));
}

function labelColour(t: ChartTheme, n: TreeNode) {
  if (n.highlight) return t.color('var(--primary-ink)');
  return n.members ? t.muted : t.foreground;
}

/** Where a node's name sits and how much room it has, by layout. */
function placeOf(n: TreeNode, layout: TreeLayout, room: TreeRoom) {
  if (layout === 'radial')
    return { position: n.children.length ? 'left' : 'right', room: room.right };
  if (!n.children.length) return { position: 'right', room: room.right };
  return { position: 'left', room: n.depth === 0 ? room.left : room.between };
}

function treeData(
  t: ChartTheme,
  n: TreeNode,
  o: { layout: TreeLayout; room: TreeRoom; tone: ChartTone },
): object {
  const place = placeOf(n, o.layout, o.room);
  return {
    name: n.id,
    id: n.id,
    itemStyle: { color: dotColour(t, n, o.tone), borderWidth: 0 },
    label: {
      ...(o.layout === 'radial' ? {} : { position: place.position }),
      color: labelColour(t, n),
      fontWeight: n.depth === 0 ? 500 : 400,
    },
    children: n.children.map((c) => treeData(t, c, o)),
  };
}

function treeTooltip(t: ChartTheme, model: TreeModel, valueLabel: string) {
  const byId = new Map(allNodes(model.root).map((n) => [n.id, n]));
  const titles = new Map<string, string>();
  const walk = (n: TreeNode, path: string[]) => {
    titles.set(n.id, [...path, n.label].join(' › '));
    n.children.forEach((c) => walk(c, [...path, n.label]));
  };
  walk(model.root, []);
  const formatter = (p: unknown) => {
    const id = (p as { data?: { id?: string } }).data?.id ?? '';
    const n = byId.get(id);
    if (!n) return '';
    const rows: TooltipRow[] = n.display
      ? [{ label: valueLabel, value: n.display, swatch: dotColour(t, n, 1) }]
      : [];
    rows.push(
      ...memberRows(
        t,
        (n.members ?? []).map((x) => (x.display ? `${x.label} · ${x.display}` : x.label)),
      ),
    );
    return tooltipHtml(titles.get(id) ?? n.label, rows);
  };
  return { ...touchTooltip(t), trigger: 'item' as const, formatter };
}

function roomFor(t: ChartTheme, model: TreeModel, o: { layout: TreeLayout; size: ChartSize }) {
  return o.layout === 'radial' ? radialRoom(t, model, o.size) : treeRoom(t, model, o.size.width);
}

function edgesFor(layout: TreeLayout, room: TreeRoom) {
  if (layout === 'radial') return radialEdges(room.right);
  return { left: room.left + 12, right: room.right + 12, top: 8, bottom: 8 };
}

export function treeOption(t: ChartTheme, input: TreeOptionInput, size: ChartSize) {
  if (!hasRoom(size)) return { series: [] };
  const layout = input.layout ?? 'horizontal';
  const room = roomFor(t, input.model, { layout, size });
  const texts = new Map(
    allNodes(input.model.root).map((n) => [n.id, treeText(t, n, placeOf(n, layout, room).room)]),
  );
  const edges = edgesFor(layout, room);
  return {
    ...introMotion(t),
    tooltip: treeTooltip(t, input.model, input.valueLabel ?? m.ui_chart_value()),
    series: [
      {
        type: 'tree',
        layout: layout === 'radial' ? 'radial' : 'orthogonal',
        orient: 'LR',
        ...edges,
        roam: false,
        expandAndCollapse: false,
        initialTreeDepth: -1,
        symbol: 'circle',
        symbolSize: 7,
        edgeShape: layout === 'radial' ? 'curve' : 'polyline',
        lineStyle: { color: t.alpha(t.muted, 0.45), width: 1, curveness: 0.5 },
        label: {
          color: t.foreground,
          fontSize: 12,
          fontFamily: t.font,
          lineHeight: LINE,
          distance: 6,
          textBorderColor: t.background,
          textBorderWidth: 3,
          formatter: (p: { data?: { id?: string } }) => texts.get(p.data?.id ?? '') ?? '',
        },
        emphasis: { focus: 'ancestor' },
        data: [treeData(t, input.model.root, { layout, room, tone: input.tone ?? 1 })],
      },
    ],
  };
}

/** A radial tree's label room: a ring outside the leaves, at most a fifth of the box. */
export function radialRoom(t: ChartTheme, model: TreeModel, size: ChartSize): TreeRoom {
  const side = Math.min(size.width, size.height);
  const leaves = allNodes(model.root).filter((n) => !n.children.length);
  const right = Math.min(
    Math.round(side * 0.2),
    120,
    Math.max(0, ...leaves.map((n) => t.textWidth(nameOf(n)))),
  );
  return { left: 64, right, between: 64 };
}

/** The radial tree's box: square in the middle, with the label ring inside it. */
function radialEdges(labelRoom: number) {
  const pad = labelRoom + 12;
  return { left: pad, right: pad, top: pad, bottom: pad };
}
