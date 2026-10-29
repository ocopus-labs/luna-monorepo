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
import { tooltipHtml, type ChartSize, type ChartTheme } from '../engine/theme';
import { chartToneVar } from '../tones';
import { touchTooltip } from './cartesian';
import { wrapLabel } from './labels';
import { isOther, OTHER_ID, type PartDatum } from './parts';
import { tileAlpha, type TreemapModel, type TreemapNode } from './treemap';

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

/** Squarified rectangles for `values` (any order kept) filling `box`. */
export function squarify(values: readonly number[], box: Rect): Rect[] {
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0 || box.w <= 0 || box.h <= 0) return values.map(() => ({ ...box, w: 0, h: 0 }));
  const scale = (box.w * box.h) / total;
  const areas = values.map((v) => v * scale);
  const out: Rect[] = [];
  let { x, y, w, h } = box;
  let i = 0;
  while (i < areas.length) {
    const side = Math.min(w, h);
    const row: number[] = [areas[i] ?? 0];
    let j = i + 1;
    while (j < areas.length && worst([...row, areas[j] ?? 0], side) <= worst(row, side)) {
      row.push(areas[j] ?? 0);
      j++;
    }
    const sum = row.reduce((a, b) => a + b, 0);
    if (w >= h) {
      const stripW = h > 0 ? sum / h : 0;
      let yy = y;
      for (const a of row) {
        const hh = stripW > 0 ? a / stripW : 0;
        out.push({ x, y: yy, w: stripW, h: hh });
        yy += hh;
      }
      x += stripW;
      w -= stripW;
    } else {
      const stripH = w > 0 ? sum / w : 0;
      let xx = x;
      for (const a of row) {
        const ww = stripH > 0 ? a / stripH : 0;
        out.push({ x: xx, y, w: ww, h: stripH });
        xx += ww;
      }
      y += stripH;
      h -= stripH;
    }
    i = j;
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
    const small = new Set(
      level.filter((n, i) => !isOther(n) && !fits(rects[i]!, o.minW, o.minH)).map((n) => n.id),
    );
    const otherAt = level.findIndex(isOther);
    const otherSmall = otherAt >= 0 && !fits(rects[otherAt]!, o.minW, o.minH);
    if (!small.size && !otherSmall) return level.map((node, i) => ({ node, rect: rects[i]! }));
    if (!small.size) {
      const named = level.filter((n) => !isOther(n));
      const last = named[named.length - 1];
      if (!last) return level.map((node, i) => ({ node, rect: rects[i]! }));
      small.add(last.id);
    }
    level = mergeOther(level, small, o);
  }
  return [];
}

export interface TreemapLayout {
  tiles: LaidTile[];
  /** Group frames with their header (grouped maps, not drilled in). */
  groups: LaidTile[];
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
  const focused = o.focus ? model.nodes.find((n) => n.id === o.focus) : undefined;
  if (focused?.children?.length)
    return { tiles: layoutLevel(focused.children, box, leaf), groups: [] };
  if (!model.grouped) return { tiles: layoutLevel(model.nodes, box, leaf), groups: [] };
  const groups = layoutLevel(model.nodes, box, {
    minW: TILE_MIN_W + GAP * 2,
    minH: HEADER_H + TILE_MIN_H + GAP * 2,
    format: o.format,
    total: model.total,
  });
  const frames: LaidTile[] = [];
  const tiles = groups.flatMap((g) => {
    if (!g.node.children?.length) return [{ node: g.node, rect: g.rect }];
    const inner: Rect = {
      x: g.rect.x + GAP,
      y: g.rect.y + HEADER_H,
      w: g.rect.w - GAP * 2,
      h: g.rect.h - HEADER_H - GAP,
    };
    const kids = layoutLevel(g.node.children, inner, leaf);
    // Every item folded into one "Other": the group is one tile, named as itself.
    if (kids.length === 1 && kids[0] && isOther(kids[0].node)) {
      return [{ node: { ...g.node, children: undefined }, rect: g.rect }];
    }
    frames.push(g);
    return kids;
  });
  return { tiles, groups: frames };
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

const pct = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });
const shareOf = (v: number) => `${pct.format(v * 100 >= 10 ? Math.round(v * 100) : v * 100)}%`;

function tileTooltip(t: ChartTheme, all: Map<string, TreemapNode>, valueLabel: string) {
  return (p: unknown) => {
    const n = all.get((p as { data?: { id?: string } }).data?.id ?? '');
    if (!n) return '';
    const sw = isOther(n) ? t.alpha(t.muted, 0.4) : t.color(chartToneVar(n.tone));
    const parent = n.parent ? all.get(n.parent) : undefined;
    const named = (n.members ?? []).slice(0, 4).map((d) => ({
      label: d.label,
      value: d.display,
      swatch: t.alpha(t.muted, 0.25),
    }));
    const more = (n.members?.length ?? 0) - named.length;
    if (more > 0)
      named.push({ label: m.ui_chart_more({ count: more }), value: '', swatch: 'transparent' });
    return tooltipHtml(parent ? `${parent.label} › ${n.label}` : n.label, [
      { label: valueLabel, value: n.display, swatch: sw },
      { label: m.ui_chart_share(), value: shareOf(n.share), swatch: sw },
      ...named,
    ]);
  };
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
    tooltip: {
      ...touchTooltip(t),
      trigger: 'item' as const,
      formatter: tileTooltip(t, all, input.valueLabel ?? m.ui_chart_value()),
    },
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
