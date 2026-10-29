/**
 * The `ChordChart` model and option (VIZ-4, ECharts 6's chord): flows both
 * ways between a few places (stock transferred between outlets, staff
 * covering shifts at each other's outlets). Use rarely: a matrix (`Heatmap`)
 * is often clearer. Readable by construction:
 *
 * - **at most `max` places** (8, one tone each): the rest, by what moves
 *   through them, are one grey "Other";
 * - every place is named in the legend beside the circle with what it sent
 *   and received (no labels around the circle to collide);
 * - a ribbon takes the colour of the place it leaves; its tooltip says
 *   both directions;
 * - links that can't be drawn are said under the chart (`cleanFlow`).
 *
 * Pure data (`test/chart-options-flow.test.ts`); draws with `flow`.
 */
import { m } from '@ocopus/i18n/messages';
import { tooltipHtml, type ChartTheme, type TooltipRow } from '../engine/theme';
import { chartToneVar, type ChartTone } from '../tones';
import { touchTooltip } from './cartesian';
import {
  cleanFlow,
  linkName,
  nodeTotals,
  type CleanFlow,
  type CleanLink,
  type FlowLink,
  type FlowNode,
} from './flow';
import { OTHER_ID, scaleText } from './parts';
import type { ValueScale } from './scale';
import { memberRows } from './sankey';
import { introMotion } from './shared';

export const MAX_PLACES = 8;

/** A drawn place: a caller's node or "Other". */
export interface ChordPlace {
  id: string;
  label: string;
  tone: ChartTone;
  sent: number;
  received: number;
  sentDisplay: string;
  receivedDisplay: string;
  members?: FlowNode[];
}

export interface ChordModel {
  places: ChordPlace[];
  links: CleanLink[];
  flow: CleanFlow;
  folded: Map<string, string>;
}

export interface ChordModelInput {
  nodes: readonly FlowNode[];
  links: readonly FlowLink[];
  scale?: ValueScale;
  max?: number;
}

/** Places ranked by what moves through them; the first `max - 1` (all, when they fit) keep their own arc. */
function rankPlaces(flow: CleanFlow, max: number) {
  const { out, into } = nodeTotals(flow.links);
  const through = (n: FlowNode) => (out.get(n.id) ?? 0) + (into.get(n.id) ?? 0);
  const ranked = [...flow.nodes].sort((a, b) => through(b) - through(a));
  const keep = ranked.length <= max ? ranked : ranked.slice(0, max - 1);
  return { keep, rest: ranked.slice(keep.length) };
}

/** Links re-pointed at "Other", added up; a flow inside "Other" stays in its figures only. */
function chordLinks(
  links: readonly CleanLink[],
  folded: ReadonlyMap<string, string>,
  fmt: (v: number) => string,
) {
  const out = new Map<string, CleanLink>();
  for (const l of links) {
    const source = folded.get(l.source) ?? l.source;
    const target = folded.get(l.target) ?? l.target;
    if (source === target) continue;
    const key = `${source}→${target}`;
    const hit = out.get(key);
    if (hit) {
      hit.value += l.value;
      hit.display = fmt(hit.value);
      hit.members = [...hit.members, ...l.members];
    } else out.set(key, { ...l, source, target, key, pending: false, members: [...l.members] });
  }
  return [...out.values()];
}

export function chordModel(input: ChordModelInput): ChordModel {
  const flow = cleanFlow({ nodes: input.nodes, links: input.links, scale: input.scale });
  const fmt = scaleText(input.scale);
  const { keep, rest } = rankPlaces(flow, Math.max(2, Math.round(input.max ?? MAX_PLACES)));
  const folded = new Map(rest.map((n) => [n.id, OTHER_ID]));
  const links = chordLinks(flow.links, folded, fmt);
  // Totals over the caller's links, so a flow inside "Other" still counts for it.
  const raw = nodeTotals(flow.links);
  const place = (n: FlowNode): ChordPlace => {
    const sent = raw.out.get(n.id) ?? 0;
    const received = raw.into.get(n.id) ?? 0;
    const tone = n.tone ?? (((flow.nodes.indexOf(n) % 8) + 1) as ChartTone);
    return {
      id: n.id,
      label: n.label,
      tone,
      sent,
      received,
      sentDisplay: fmt(sent),
      receivedDisplay: fmt(received),
    };
  };
  const places = keep.map(place);
  if (rest.length) {
    const sent = rest.reduce((a, n) => a + (raw.out.get(n.id) ?? 0), 0);
    const received = rest.reduce((a, n) => a + (raw.into.get(n.id) ?? 0), 0);
    places.push({
      id: OTHER_ID,
      label: m.ui_chart_other(),
      tone: 'muted',
      sent,
      received,
      sentDisplay: fmt(sent),
      receivedDisplay: fmt(received),
      members: rest,
    });
  }
  return { places, links, flow, folded };
}

/** "Other · 3 items" for "Other". */
export function placeName(p: ChordPlace): string {
  return p.members ? `${p.label} · ${m.ui_chart_item_count({ count: p.members.length })}` : p.label;
}

export function placeColour(t: ChartTheme, p: ChordPlace | undefined): string {
  if (!p) return t.muted;
  return p.members ? t.alpha(t.muted, 0.45) : t.color(chartToneVar(p.tone));
}

function chordTooltip(t: ChartTheme, model: ChordModel, valueLabel: string) {
  const byId = new Map(model.places.map((p) => [p.id, p]));
  const linkRows = (l: CleanLink): TooltipRow[] => {
    const back = model.links.find((x) => x.source === l.target && x.target === l.source);
    const rows: TooltipRow[] = [
      { label: valueLabel, value: l.display, swatch: placeColour(t, byId.get(l.source)) },
    ];
    if (back)
      rows.push({
        label: linkName(byId, back),
        value: back.display,
        swatch: placeColour(t, byId.get(back.source)),
      });
    return rows;
  };
  const placeRows = (p: ChordPlace): TooltipRow[] => [
    { label: m.ui_chart_flow_out(), value: p.sentDisplay, swatch: placeColour(t, p) },
    { label: m.ui_chart_flow_in(), value: p.receivedDisplay, swatch: placeColour(t, p) },
    ...memberRows(
      t,
      (p.members ?? []).map((x) => x.label),
    ),
  ];
  const formatter = (q: unknown) => {
    const { dataType, data } = q as { dataType?: string; data?: { id?: string; name?: string } };
    if (dataType === 'edge') {
      const l = model.links.find((x) => x.key === data?.id);
      return l ? tooltipHtml(linkName(byId, l), linkRows(l)) : '';
    }
    const p = byId.get(data?.name ?? '');
    return p ? tooltipHtml(placeName(p), placeRows(p)) : '';
  };
  return { ...touchTooltip(t), trigger: 'item' as const, formatter };
}

export interface ChordOptionInput {
  model: ChordModel;
  valueLabel?: string;
}

export function chordOption(t: ChartTheme, input: ChordOptionInput) {
  const { model } = input;
  if (!model.links.length) return { series: [] };
  return {
    ...introMotion(t),
    tooltip: chordTooltip(t, model, input.valueLabel ?? m.ui_chart_value()),
    series: [
      {
        type: 'chord',
        center: ['50%', '50%'],
        radius: ['84%', '96%'],
        startAngle: 90,
        padAngle: 2,
        minAngle: 3,
        clockwise: true,
        label: { show: false },
        itemStyle: { borderRadius: 2, borderWidth: 0 },
        // A ribbon is filled with the colour of the place it leaves ('source'), light.
        lineStyle: { width: 0, color: 'source', opacity: 0.38 },
        emphasis: { focus: 'adjacency', lineStyle: { opacity: 0.7 } },
        data: model.places.map((p) => ({ name: p.id, itemStyle: { color: placeColour(t, p) } })),
        links: model.links.map((l) => ({
          id: l.key,
          source: l.source,
          target: l.target,
          value: l.value,
        })),
      },
    ],
  };
}
