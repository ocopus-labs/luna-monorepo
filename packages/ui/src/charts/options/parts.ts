/**
 * Part-of-whole data, shared by the VIZ-3 charts (pie, donut, waffle,
 * treemap, the Kpi `MiniDonut`). Pure data, no runtime:
 * `test/chart-options-parts.test.ts`.
 *
 * The rules (GUIDE.md, "Part of a whole"; dataviz skill):
 *
 * - **Sorted**, biggest first, so the reader compares from the top.
 * - **At most `max` parts** (6 by default): the rest, and every part under
 *   `minShare` of the total, go into one **"Other"** part, drawn in a quiet
 *   muted grey (not hatched: hatching means "not yet"), named with its items
 *   in the tooltip and the table. A single leftover stays itself (the legend
 *   names every drawn part).
 * - **Colour follows the item, never its rank**: a part keeps the tone the
 *   caller gave it (or its place in the caller's list), so a filter that
 *   drops one slice doesn't repaint the rest.
 * - Only finite values ≥ 0 are parts. Anything else (a refund that made a
 *   category negative, a missing figure) is **left out and said so**, never
 *   silently dropped (`leftOut`); a zero is a part of nothing and is skipped.
 * - Shares are rounded by the largest remainder, so they add up to 100 %.
 */
import { moneyText } from '../../page/format';
import type { ChartTone } from '../tones';
import type { ValueScale } from './scale';

/** One part of a whole (a payment mode, a category, a channel). */
export interface PartDatum {
  id: string;
  label: string;
  /** The server figure (one currency per chart; never summed across currencies). */
  value: number;
  /** Preformatted for the legend, tooltip and table ("₹42,300", "128 orders"). */
  display: string;
  /** Its tone; default: its place in the caller's list (chart-1, chart-2 …). */
  tone?: ChartTone;
  /** Not settled yet (due, pending): hatched in its tone, and its label should say so. */
  pending?: boolean;
}

/** A drawn part: a real item, or the "Other" bucket. */
export interface PartSlice {
  id: string;
  label: string;
  value: number;
  display: string;
  tone: ChartTone;
  /** 0–1 of the total. */
  share: number;
  /** "42%" (largest remainder, adds up to 100 %); "<1%" for a sliver. */
  shareText: string;
  pending?: boolean;
  /** Set on the "Other" bucket: the items it holds, biggest first. */
  members?: readonly PartDatum[];
}

export interface PartGroupOptions {
  /** Most parts drawn, "Other" included (default 6; at most 24, pies at most 8). */
  max?: number;
  /** Parts under this share of the total go into "Other" (default 0.03). */
  minShare?: number;
  /** How the chart formats a figure it adds up itself ("Other", the total). */
  scale?: ValueScale;
  otherLabel: string;
}

export interface PartGroups {
  /** Drawn parts, biggest first, "Other" last. */
  slices: PartSlice[];
  /** Every valid item, biggest first, with its own share (the text equivalent). */
  items: PartSlice[];
  total: number;
  totalDisplay: string;
  /** Items left out: not a finite figure ≥ 0. */
  leftOut: PartDatum[];
}

export const OTHER_ID = '__other';
const MAX_TONES = 8;
/** Most parts any chart draws on its own (a flat treemap; pies stop at 8). */
const MAX_PARTS = 24;
const plain = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/** A figure the chart adds up itself, formatted like the caller's (one currency). */
export function scaleText(scale: ValueScale | undefined): (value: number) => string {
  switch (scale?.kind) {
    case 'money':
      return (v) => moneyText(v, scale.currency)?.short ?? '';
    case 'count':
      return (v) => whole.format(v);
    case 'percent':
      return (v) => `${plain.format(v)}%`;
    case 'number':
      return scale.format ?? ((v) => plain.format(v));
    default:
      return (v) => plain.format(v);
  }
}

/** A part's figure can be drawn: finite and not below zero. */
export function validPart(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Whole-percent shares that add up to 100 (largest remainder). A share that
 * rounds to 0 but isn't zero reads "<1%".
 */
export function shareTexts(values: readonly number[]): string[] {
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0) return values.map(() => '0%');
  const raw = values.map((v) => (v / total) * 100);
  const floors = raw.map(Math.floor);
  let left = 100 - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, rest: r - Math.floor(r) }))
    .sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    floors[i] = (floors[i] ?? 0) + 1;
    left -= 1;
  }
  return floors.map((f, i) => (f === 0 && (values[i] ?? 0) > 0 ? '<1%' : `${f}%`));
}

/** The caller's tone, else its place in the list (never cycled: past 8 it is Other anyway). */
function toneAt(d: PartDatum, index: number): ChartTone {
  return d.tone ?? (((index % MAX_TONES) + 1) as ChartTone);
}

function withShares<T extends Omit<PartSlice, 'share' | 'shareText'>>(
  parts: readonly T[],
  total: number,
): (T & Pick<PartSlice, 'share' | 'shareText'>)[] {
  const texts = shareTexts(parts.map((p) => p.value));
  return parts.map((p, i) => ({
    ...p,
    share: total > 0 ? p.value / total : 0,
    shareText: texts[i] ?? '0%',
  }));
}

/** Splits the sorted items into those drawn on their own and those that go into "Other". */
function splitOther(sorted: readonly PartSlice[], max: number, minShare: number) {
  const fitsAll = sorted.length <= max && sorted.every((s) => s.share >= minShare);
  if (fitsAll) return { own: [...sorted], rest: [] as PartSlice[] };
  const own = sorted.slice(0, max - 1).filter((s) => s.share >= minShare);
  return { own, rest: sorted.slice(own.length) };
}

/**
 * The parts to draw: sorted, at most `max` with "Other", tones kept, shares
 * that add up. `items` keeps every valid item for the text equivalent.
 */
export function groupParts(data: readonly PartDatum[], o: PartGroupOptions): PartGroups {
  const max = Math.min(MAX_PARTS, Math.max(2, Math.round(o.max ?? 6)));
  const minShare = Math.max(0, o.minShare ?? 0.03);
  const format = scaleText(o.scale);
  const leftOut = data.filter((d) => !validPart(d.value));
  const valid = data
    .map((d, i) => ({ d, tone: toneAt(d, i) }))
    .filter(({ d }) => validPart(d.value) && d.value > 0);
  const total = valid.reduce((a, { d }) => a + d.value, 0);
  const sorted = valid
    .map(({ d, tone }) => ({ ...d, tone }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  const items = withShares(sorted, total);
  const { own, rest } = splitOther(items, max, minShare);
  const drawn: Omit<PartSlice, 'share' | 'shareText'>[] = [...own];
  // A single leftover stays itself (named in the legend): "Other · 1 item" says less.
  if (rest.length === 1 && rest[0]) drawn.push(rest[0]);
  else if (rest.length > 1) {
    const value = rest.reduce((a, s) => a + s.value, 0);
    drawn.push({
      id: OTHER_ID,
      label: o.otherLabel,
      value,
      display: format(value),
      tone: 'muted',
      members: rest,
    });
  }
  return {
    slices: withShares(drawn, total),
    items,
    total,
    totalDisplay: format(total),
    leftOut,
  };
}

/** The tone of a drawn part as a CSS colour: "Other" is a quiet grey, never a series tone. */
export function isOther(slice: Pick<PartSlice, 'id'>): boolean {
  return slice.id === OTHER_ID;
}

/** One arc of a markup ring (`MiniDonut`): where it starts and how long it is, in px of stroke. */
export interface RingArc {
  id: string;
  /** Distance along the circle from 12 o'clock. */
  start: number;
  length: number;
}

/**
 * The arcs of a markup ring of circumference `c`, a `gap` px apart (none
 * for a single part). A sliver keeps at least 1.5 px so it is seen.
 */
export function ringArcs(
  slices: readonly Pick<PartSlice, 'id' | 'share'>[],
  c: number,
  gap = 2,
): RingArc[] {
  const g = slices.length > 1 ? gap : 0;
  let at = 0;
  return slices.map((s) => {
    const full = s.share * c;
    const arc = { id: s.id, start: at + g / 2, length: Math.max(1.5, full - g) };
    at += full;
    return arc;
  });
}
