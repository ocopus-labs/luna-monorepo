/**
 * The hierarchy model shared by `TreemapChart` and `SunburstChart` (VIZ-3):
 * flat items, or one level of groups (category → item), turned into sorted
 * parts with "Other" buckets (`groupParts`) and shares of the whole; plus
 * the text equivalent's rows (every item, whatever the box size). The
 * treemap folds further by geometry (`treemap-layout.ts`); the sunburst by
 * slice angle (`sunburst.ts`). Pure data (`test/chart-options-parts.test.ts`).
 */
import { m } from '@ocopus/i18n/messages';
import { tooltipHtml, type ChartTheme, type TooltipRow } from '../engine/theme';
import { chartToneVar, type ChartTone } from '../tones';
import { touchTooltip } from './cartesian';
import {
  groupParts,
  isOther,
  scaleText,
  shareTexts,
  validPart,
  type PartDatum,
  type PartSlice,
} from './parts';
import type { ValueScale } from './scale';

export interface TreemapItem {
  id: string;
  label: string;
  /** The figure (a leaf); a group's is the sum of its children. */
  value?: number;
  /** Preformatted; a group without one gets its sum in `scale`. */
  display?: string;
  /** A group's tone (default: its place in the list). */
  tone?: ChartTone;
  /** One level of items under this group. */
  children?: readonly TreemapItem[];
}

/** A drawn part with its children (a group) and its group. */
export interface TreemapNode extends PartSlice {
  parent?: string;
  children?: TreemapNode[];
}

export interface TreemapModel {
  nodes: TreemapNode[];
  grouped: boolean;
  total: number;
  totalDisplay: string;
  /** Leaves without a figure or below zero. */
  leftOut: TreemapItem[];
}

export interface TreemapModelInput {
  items: readonly TreemapItem[];
  scale?: ValueScale;
  /** Share of the total under which an item goes into "Other". */
  minShare: number;
  /** Share under which a whole group goes into "Other" (default `minShare`). */
  groupMinShare?: number;
  /** Most groups (default 6), tiles of a flat map (default 12), items per group (default 8). */
  maxGroups?: number;
  maxTiles?: number;
  maxChildren?: number;
  /** The one tone of a flat map (default chart-1). */
  tone?: ChartTone;
}

const leafValid = (d: TreemapItem) => validPart(d.value);

function asPart(d: TreemapItem, value: number, format: (v: number) => string): PartDatum {
  return { id: d.id, label: d.label, value, display: d.display ?? format(value), tone: d.tone };
}

/** A tint of a tone for a tile: strongest for the biggest, never past 55 %. */
export function tileAlpha(rank: number, count: number): number {
  if (count <= 1) return 0.5;
  return +(0.55 - (0.33 * rank) / (count - 1)).toFixed(3);
}

interface GroupContext {
  input: TreemapModelInput;
  total: number;
  format: (v: number) => string;
  otherLabel: string;
}

/** A group with its items, folded into "Other" past the share a tile needs. */
function groupNode(s: PartSlice, src: TreemapItem | undefined, ctx: GroupContext): TreemapNode {
  if (!src?.children?.length) return { ...s };
  const kids = src.children
    .filter(leafValid)
    .map((c) => asPart({ ...c, tone: s.tone }, c.value ?? 0, ctx.format));
  const share = ctx.total > 0 ? s.value / ctx.total : 0;
  // Inside a group, a tile needs the same absolute room: scale the share up.
  const inner = groupParts(kids, {
    max: ctx.input.maxChildren ?? 8,
    minShare: share > 0 ? Math.min(0.5, ctx.input.minShare / share) : 1,
    scale: ctx.input.scale,
    otherLabel: ctx.otherLabel,
  });
  return {
    ...s,
    children: inner.slices.map((c) => ({
      ...c,
      tone: s.tone,
      parent: s.id,
      // Share of the whole, for the tooltip.
      share: ctx.total > 0 ? c.value / ctx.total : 0,
    })),
  };
}

/** Top-level parts (a group's figure is the sum of its valid items) and what was left out. */
function topParts(items: readonly TreemapItem[], fmt: (v: number) => string) {
  const tops: PartDatum[] = [];
  for (const d of items) {
    const kids = d.children?.length ? d.children.filter(leafValid) : null;
    if (kids)
      tops.push(
        asPart(
          d,
          kids.reduce((a, c) => a + (c.value ?? 0), 0),
          fmt,
        ),
      );
    else if (leafValid(d)) tops.push(asPart(d, d.value ?? 0, fmt));
  }
  return tops;
}

/** How many top-level parts, and under which share they fold, for a flat or grouped map. */
function topLimits(input: TreemapModelInput, grouped: boolean) {
  if (!grouped) return { max: input.maxTiles ?? 12, minShare: input.minShare };
  return { max: input.maxGroups ?? 6, minShare: input.groupMinShare ?? input.minShare };
}

/** Groups, their items folded into "Other" past the share a label needs. */
export function treemapModel(input: TreemapModelInput): TreemapModel {
  const grouped = input.items.some((d) => d.children?.length);
  const otherLabel = m.ui_chart_other();
  const fmt = scaleText(input.scale);
  const top = groupParts(topParts(input.items, fmt), {
    ...topLimits(input, grouped),
    scale: input.scale,
    otherLabel,
  });
  const byId = new Map(input.items.map((d) => [d.id, d]));
  const ctx = { input, total: top.total, format: fmt, otherLabel };
  const flatTone = (s: PartSlice) => (isOther(s) ? s.tone : (input.tone ?? 1));
  const nodes: TreemapNode[] = top.slices.map((s) =>
    grouped ? groupNode(s, byId.get(s.id), ctx) : { ...s, tone: flatTone(s) },
  );
  const leftOut = treemapLeftOut(input.items);
  return { nodes, grouped, total: top.total, totalDisplay: top.totalDisplay, leftOut };
}

/** A row of the text equivalent: every valid leaf, with its group. */
export interface TreemapRow {
  id: string;
  label: string;
  group?: string;
  display: string;
  shareText: string;
}

/**
 * Every leaf for the table and the read-out, whatever the box size: groups
 * biggest first, items biggest first inside them, shares of the whole that
 * add up to 100 %.
 */
export function treemapRows(items: readonly TreemapItem[], scale?: ValueScale): TreemapRow[] {
  const fmt = scaleText(scale);
  const leaves: {
    id: string;
    label: string;
    group?: string;
    value: number;
    display: string;
    groupSum: number;
  }[] = [];
  for (const d of items) {
    if (d.children?.length) {
      const kids = d.children.filter(leafValid);
      const sum = kids.reduce((a, c) => a + (c.value ?? 0), 0);
      for (const c of kids)
        leaves.push({
          id: `${d.id}/${c.id}`,
          label: c.label,
          group: d.label,
          value: c.value ?? 0,
          display: c.display ?? fmt(c.value ?? 0),
          groupSum: sum,
        });
    } else if (leafValid(d))
      leaves.push({
        id: d.id,
        label: d.label,
        value: d.value ?? 0,
        display: d.display ?? fmt(d.value ?? 0),
        groupSum: d.value ?? 0,
      });
  }
  const valued = leaves.filter((l) => l.value > 0);
  valued.sort(
    (a, b) =>
      b.groupSum - a.groupSum || (a.group ?? '').localeCompare(b.group ?? '') || b.value - a.value,
  );
  const texts = shareTexts(valued.map((l) => l.value));
  return valued.map((l, i) => ({
    id: l.id,
    label: l.label,
    group: l.group,
    display: l.display,
    shareText: texts[i] ?? '0%',
  }));
}

/** Leaves (and childless items) left out: no figure, or below zero. */
export function treemapLeftOut(items: readonly TreemapItem[]): TreemapItem[] {
  return items.flatMap((d) =>
    d.children?.length ? d.children.filter((c) => !leafValid(c)) : leafValid(d) ? [] : [d],
  );
}

const pct = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });

/** "12%" from 10 % up, "4.6%" below. */
export function shareOf(v: number): string {
  const p = v * 100;
  return `${pct.format(p >= 10 ? Math.round(p) : p)}%`;
}

/** The swatch of a node: its group's tone, or a quiet grey for "Other". */
export function nodeColour(t: ChartTheme, n: TreemapNode, all: Map<string, TreemapNode>): string {
  const owner = (n.parent && all.get(n.parent)) || n;
  const of = isOther(n) ? n : owner;
  return isOther(of) ? t.alpha(t.muted, 0.4) : t.color(chartToneVar(of.tone));
}

/** "Other"'s biggest items and how many more, for its tooltip. */
function memberRows(t: ChartTheme, n: TreemapNode): TooltipRow[] {
  const members = n.members ?? [];
  const rows: TooltipRow[] = members.slice(0, 4).map((d) => ({
    label: d.label,
    value: d.display,
    swatch: t.alpha(t.muted, 0.25),
  }));
  const more = members.length - rows.length;
  if (more > 0)
    rows.push({ label: m.ui_chart_more({ count: more }), value: '', swatch: 'transparent' });
  return rows;
}

/**
 * The item tooltip of a treemap tile or a sunburst slice: "Group › Item",
 * its figure and share of the whole; "Other" names what it holds.
 */
export function nodeTooltip(t: ChartTheme, all: Map<string, TreemapNode>, valueLabel: string) {
  const formatter = (p: unknown) => {
    const n = all.get((p as { data?: { id?: string } }).data?.id ?? '');
    if (!n) return '';
    const sw = nodeColour(t, n, all);
    const parent = n.parent ? all.get(n.parent) : undefined;
    return tooltipHtml(parent ? `${parent.label} › ${n.label}` : n.label, [
      { label: valueLabel, value: n.display, swatch: sw },
      { label: m.ui_chart_share(), value: shareOf(n.share), swatch: sw },
      ...memberRows(t, n),
    ]);
  };
  return { ...touchTooltip(t), trigger: 'item' as const, formatter };
}
