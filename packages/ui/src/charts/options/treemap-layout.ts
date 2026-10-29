/**
 * The `TreemapChart` layout and option (VIZ-3), drawn with the `custom`
 * series from our own squarified layout, so every tile's size is known
 * before it is drawn:
 *
 * - tiles are laid out with the squarify algorithm (Bruls, Huizing, van
 *   Wijk), biggest first, "Other" last;
 * - **any tile too small for its name and figure** (under `TILE_MIN_W` ×
 *   `TILE_MIN_H` after the gaps) is folded into "Other" and the level is laid
 *   out again, until every tile holds its label. Nothing is drawn without a
 *   name; what "Other" holds is in its tooltip and in the table;
 * - names wrap by words inside the tile and are cut with "…" only past its
 *   height; figures are never broken;
 * - groups (one level, `children`) get a header strip with name and figure
 *   and their items laid out inside; a group too small for a header and one
 *   tile goes into an "Other" group. Tap a group to see only its items.
 *
 * Fills are tints (≤ 55 % of a tone), the text is always `foreground`.
 * Pure data (`test/chart-options-parts.test.ts`).
 */
import { m } from '@ocopus/i18n/messages';
import type { ChartSize, ChartTheme } from '../engine/theme';
import { chartToneVar } from '../tones';
import { wrapLabel } from './labels';
import { isOther, OTHER_ID, type PartDatum } from './parts';
import { nodeTooltip, tileAlpha, type TreemapModel, type TreemapNode } from './treemap';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A tile's label (a name line and the figure) needs this much room. */
export const TILE_MIN_W = 64;
export const TILE_MIN_H = 44;
/** A group's header strip. */
export const HEADER_H = 22;
const GAP = 2;
const PAD_X = 8;
const PAD_Y = 6;
const LINE = 16;

const worst = (row: readonly number[], side: number): number => {
  const s = row.reduce((a, b) => a + b, 0);
  if (s <= 0 || side <= 0) return Infinity;
  const max = Math.max(...row);
  const min = Math.min(...row);
  return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min));
};

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const hasArea = (r: Rect) => r.w > 0 && r.h > 0;

/** The longest run of areas from `i` that keeps the row's worst aspect ratio falling. */
function takeRow(areas: readonly number[], i: number, side: number): number[] {
  const row = [areas[i] ?? 0];
  for (let j = i + 1; j < areas.length; j++) {
    const next = [...row, areas[j] ?? 0];
    if (worst(next, side) > worst(row, side)) break;
    row.push(areas[j] ?? 0);
  }
  return row;
}

/** Places a row along the short side of `box`; returns its rectangles and the room left. */
function placeRow(row: readonly number[], box: Rect): { rects: Rect[]; rest: Rect } {
  const across = box.w >= box.h;
  const length = across ? box.h : box.w;
  const thick = length > 0 ? sum(row) / length : 0;
  let at = across ? box.y : box.x;
  const rects = row.map((a) => {
    const span = thick > 0 ? a / thick : 0;
    const r = across
      ? { x: box.x, y: at, w: thick, h: span }
      : { x: at, y: box.y, w: span, h: thick };
    at += span;
    return r;
  });
  const rest = across
    ? { ...box, x: box.x + thick, w: box.w - thick }
    : { ...box, y: box.y + thick, h: box.h - thick };
  return { rects, rest };
}

/** Squarified rectangles for `values` (any order kept) filling `box`. */
export function squarify(values: readonly number[], box: Rect): Rect[] {
  const total = sum(values);
  if (total <= 0 || !hasArea(box)) return values.map(() => ({ ...box, w: 0, h: 0 }));
  const areas = values.map((v) => (v * box.w * box.h) / total);
  const out: Rect[] = [];
  let room = box;
  for (let i = 0; i < areas.length;) {
    const row = takeRow(areas, i, Math.min(room.w, room.h));
    const placed = placeRow(row, room);
    out.push(...placed.rects);
    room = placed.rest;
    i += row.length;
  }
  return out;
}

/** A rectangle shrunk by the gap on every side (the page-colour gap between tiles). */
export function inset(r: Rect, by = GAP / 2): Rect {
  return { x: r.x + by, y: r.y + by, w: Math.max(0, r.w - 2 * by), h: Math.max(0, r.h - 2 * by) };
}

const fits = (r: Rect, minW: number, minH: number) => r.w >= minW && r.h >= minH;

interface FoldOptions {
  minW: number;
  minH: number;
  format: (v: number) => string;
  /** The whole map's total, for "Other"'s share. */
  total: number;
}

/** Merges `fold` into the level's "Other" node (made if missing), "Other" last. */
function mergeOther(
  nodes: readonly TreemapNode[],
  fold: ReadonlySet<string>,
  o: FoldOptions,
): TreemapNode[] {
  const keep = nodes.filter((n) => !fold.has(n.id) && !isOther(n));
  const prev = nodes.find(isOther);
  const moved = nodes.filter((n) => fold.has(n.id) && !isOther(n));
  const members: PartDatum[] = [...(prev?.members ?? []), ...moved].sort(
    (a, b) => b.value - a.value,
  );
  if (!members.length) return [...keep];
  const value = members.reduce((a, d) => a + d.value, 0);
  const other: TreemapNode = {
    id: OTHER_ID,
    label: m.ui_chart_other(),
    value,
    display: o.format(value),
    tone: 'muted',
    share: o.total > 0 ? value / o.total : 0,
    shareText: '',
    members,
    parent: prev?.parent ?? nodes[0]?.parent,
  };
  return [...keep, other];
}

export interface LaidTile {
  node: TreemapNode;
  rect: Rect;
}

const laid = (level: readonly TreemapNode[], rects: readonly Rect[]): LaidTile[] =>
  level.map((node, i) => ({ node, rect: rects[i] ?? { x: 0, y: 0, w: 0, h: 0 } }));

/**
 * The tiles of one pass that must join "Other": every named tile too small
 * for its label; when only "Other" itself is too small, the smallest named
 * tile (so "Other" grows). Empty when everything fits, or nothing can move.
 */
function tilesToFold(level: readonly TreemapNode[], rects: readonly Rect[], o: FoldOptions) {
  const tooSmall = (i: number) => !fits(rects[i] ?? { x: 0, y: 0, w: 0, h: 0 }, o.minW, o.minH);
  const small = new Set(level.filter((n, i) => !isOther(n) && tooSmall(i)).map((n) => n.id));
  if (small.size) return small;
  // Only "Other" is too small: the smallest named tile joins it, so it grows.
  const otherSmall = level.some((n, i) => isOther(n) && tooSmall(i));
  const last = level.filter((n) => !isOther(n)).at(-1);
  if (otherSmall && last) small.add(last.id);
  return small;
}

/**
 * Lays out one level in `box`, folding into "Other" every tile smaller than
 * `minW × minH` (after the gap) until all fit. "Other" itself too small:
 * the smallest named tile joins it, so it grows.
 */
export function layoutLevel(nodes: readonly TreemapNode[], box: Rect, o: FoldOptions): LaidTile[] {
  let level = [...nodes];
  for (let guard = 0; guard <= nodes.length + 1; guard++) {
    const rects = squarify(
      level.map((n) => n.value),
      box,
    ).map((r) => inset(r));
    const fold = tilesToFold(level, rects, o);
    if (!fold.size) return laid(level, rects);
    level = mergeOther(level, fold, o);
  }
  return [];
}

export interface TreemapLayout {
  tiles: LaidTile[];
  /** Group frames with their header (grouped maps, not drilled in). */
  groups: LaidTile[];
}

/** The room inside a group frame, under its header. */
const groupInner = (r: Rect): Rect => ({
  x: r.x + GAP,
  y: r.y + HEADER_H,
  w: r.w - GAP * 2,
  h: r.h - HEADER_H - GAP,
});

/** A group's own tiles, or the group as one tile when every item folded into "Other". */
function groupTiles(g: LaidTile, leaf: FoldOptions): { tiles: LaidTile[]; framed: boolean } {
  if (!g.node.children?.length) return { tiles: [g], framed: false };
  const kids = layoutLevel(g.node.children, groupInner(g.rect), leaf);
  const allFolded = kids.length === 1 && isOther(kids[0]!.node);
  if (allFolded)
    return { tiles: [{ node: { ...g.node, children: undefined }, rect: g.rect }], framed: false };
  return { tiles: kids, framed: true };
}

/** A grouped map: the groups (with room for a header and one tile), then their items inside. */
function groupedLayout(model: TreemapModel, box: Rect, leaf: FoldOptions): TreemapLayout {
  const groups = layoutLevel(model.nodes, box, {
    ...leaf,
    minW: TILE_MIN_W + GAP * 2,
    minH: HEADER_H + TILE_MIN_H + GAP * 2,
  });
  const out: TreemapLayout = { tiles: [], groups: [] };
  for (const g of groups) {
    const { tiles, framed } = groupTiles(g, leaf);
    out.tiles.push(...tiles);
    if (framed) out.groups.push(g);
  }
  return out;
}

/**
 * The whole map in a `size` box: flat, grouped, or one group drilled into
 * (`focus`, its items in the whole box).
 */
export function treemapLayout(
  model: TreemapModel,
  size: ChartSize,
  o: { focus?: string | null; format: (v: number) => string },
): TreemapLayout {
  const box: Rect = { x: 0, y: 0, w: size.width, h: size.height };
  const leaf = { minW: TILE_MIN_W, minH: TILE_MIN_H, format: o.format, total: model.total };
  const focused = model.nodes.find((n) => n.id === o.focus)?.children;
  if (focused?.length) return { tiles: layoutLevel(focused, box, leaf), groups: [] };
  if (!model.grouped) return { tiles: layoutLevel(model.nodes, box, leaf), groups: [] };
  return groupedLayout(model, box, leaf);
}

/** The tile's text: the name wrapped into the lines its height allows, then the figure. */
export function tileText(t: ChartTheme, n: TreemapNode, r: Rect): string {
  const room = Math.max(8, r.w - PAD_X * 2);
  const lines = Math.max(1, Math.floor((r.h - PAD_Y * 2) / LINE) - 1);
  const name = n.members
    ? `${n.label} · ${m.ui_chart_item_count({ count: n.members.length })}`
    : n.label;
  const figure = wrapLabel(t, { text: n.display, room, lines: 1 })[0] ?? '';
  return [...wrapLabel(t, { text: name, room, lines: Math.min(3, lines) }), figure].join('\n');
}

const key = (n: TreemapNode) => (n.parent ? `${n.parent}/${n.id}` : n.id);

function fillOf(t: ChartTheme, n: TreemapNode, rank: number, count: number): string {
  if (isOther(n)) return t.alpha(t.muted, 0.22);
  return t.alpha(t.color(chartToneVar(n.tone)), tileAlpha(rank, count));
}

interface Drawn {
  id: string;
  rect: Rect;
  fill: string;
  text: string;
  header?: boolean;
}

/** Every rectangle to draw, group frames first, with fills by rank inside each level. */
export function treemapShapes(t: ChartTheme, layout: TreemapLayout): Drawn[] {
  const frames: Drawn[] = layout.groups.map((g) => ({
    id: key(g.node),
    rect: g.rect,
    fill: t.alpha(isOther(g.node) ? t.muted : t.color(chartToneVar(g.node.tone)), 0.1),
    text:
      wrapLabel(t, {
        text: `${g.node.label} · ${g.node.display}`,
        room: Math.max(8, g.rect.w - 12),
        lines: 1,
      })[0] ?? '',
    header: true,
  }));
  const byParent = new Map<string, LaidTile[]>();
  for (const tile of layout.tiles) {
    const p = tile.node.parent ?? '';
    byParent.set(p, [...(byParent.get(p) ?? []), tile]);
  }
  const tiles: Drawn[] = [];
  for (const level of byParent.values()) {
    const named = level.filter((x) => !isOther(x.node));
    level.forEach((tile) => {
      tiles.push({
        id: key(tile.node),
        rect: tile.rect,
        fill: fillOf(t, tile.node, named.indexOf(tile), named.length),
        text: tileText(t, tile.node, tile.rect),
      });
    });
  }
  return [...frames, ...tiles];
}

export interface TreemapOptionInput {
  model: TreemapModel;
  focus?: string | null;
  format: (v: number) => string;
  valueLabel?: string;
}

/** Every node (groups, tiles, "Other"s) by its drawn id, for the tooltip. */
export function treemapIndex(model: TreemapModel, layout: TreemapLayout): Map<string, TreemapNode> {
  const all = new Map<string, TreemapNode>();
  for (const n of model.nodes) all.set(n.id, n);
  for (const tile of [...layout.groups, ...layout.tiles]) all.set(key(tile.node), tile.node);
  return all;
}

export function treemapOption(t: ChartTheme, input: TreemapOptionInput, size: ChartSize) {
  if (size.width <= 0 || size.height <= 0) return { series: [] };
  const layout = treemapLayout(input.model, size, { focus: input.focus, format: input.format });
  const shapes = treemapShapes(t, layout);
  const all = treemapIndex(input.model, layout);
  return {
    ...(t.motion
      ? { animationDuration: 300, animationEasing: 'cubicOut' as const }
      : { animation: false }),
    textStyle: { fontFamily: t.font },
    tooltip: nodeTooltip(t, all, input.valueLabel ?? m.ui_chart_value()),
    series: [
      {
        type: 'custom',
        coordinateSystem: 'none',
        data: shapes.map((s) => ({ id: s.id, value: [s.rect.x, s.rect.y] })),
        renderItem: (params: { dataIndex: number }) => {
          const s = shapes[params.dataIndex];
          if (!s) return null;
          return {
            type: 'group',
            children: [
              {
                type: 'rect',
                shape: { x: s.rect.x, y: s.rect.y, width: s.rect.w, height: s.rect.h, r: 4 },
                style: { fill: s.fill },
                emphasis: s.header
                  ? undefined
                  : { style: { stroke: t.alpha(t.foreground, 0.55), lineWidth: 1 } },
              },
              {
                type: 'text',
                silent: true,
                x: s.rect.x + (s.header ? 6 : PAD_X),
                y: s.rect.y + (s.header ? 4 : PAD_Y),
                style: {
                  text: s.text,
                  fill: t.foreground,
                  font: `${s.header ? 500 : 400} 12px ${t.font}`,
                  lineHeight: LINE,
                },
              },
            ],
          };
        },
      },
    ],
  };
}
