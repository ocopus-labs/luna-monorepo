/**
 * Nodes and links, shared by the VIZ-4 flow charts (`SankeyChart`,
 * `ChordChart`, `NetworkGraph`). Pure data, no runtime:
 * `test/chart-options-flow.test.ts`.
 *
 * The rules (GUIDE.md, "Flows, relations and hierarchies"):
 *
 * - A link is drawn only when its figure is finite and above zero and both
 *   its ends are in the node list. Anything else is **left out and said
 *   so** in one visible line under the chart, never silently dropped.
 * - A link from a node to itself, or (for a sankey) one that would close a
 *   loop, is left out and said so too. The biggest links are kept first, so
 *   the loop is broken at its smallest link.
 * - Two links with the same ends are one flow: their figures add up.
 * - Nodes without a drawn link are not drawn (they are still in the table
 *   when the chart lists nodes).
 */
import { m } from '@ocopus/i18n/messages';
import type { ChartTone } from '../tones';
import { scaleText, shareTexts } from './parts';
import type { ValueScale } from './scale';

/** A place a flow starts or ends (a channel, a payment mode, a store). */
export interface FlowNode {
  id: string;
  label: string;
  /** Its tone; default: by its place (see each chart). */
  tone?: ChartTone;
}

/** A flow from one node to another. */
export interface FlowLink {
  source: string;
  target: string;
  /** The server figure (one currency per chart; never summed across currencies). */
  value: number;
  /** Preformatted for the tooltip, the read-out and the table ("₹42,300"). */
  display?: string;
  /** Not settled yet (in transit, to verify): hatched, with a legend entry. */
  pending?: boolean;
}

/** Links that were not drawn, by reason. */
export interface FlowLeftOut {
  /** No figure, or not above zero. */
  figure: FlowLink[];
  /** An end that is not in the node list. */
  unknown: FlowLink[];
  /** To itself, or (sankey) closing a loop. */
  loops: FlowLink[];
}

/** A drawn link: its ends, figure and the caller's links it stands for. */
export interface CleanLink extends FlowLink {
  /** `source→target` (plus `|p` when pending). */
  key: string;
  display: string;
  /** The caller's links merged into this one (duplicates, later "Other"). */
  members: FlowLink[];
}

export interface CleanFlow {
  nodes: FlowNode[];
  links: CleanLink[];
  leftOut: FlowLeftOut;
  byId: Map<string, FlowNode>;
}

export interface CleanFlowInput {
  nodes: readonly FlowNode[];
  links: readonly FlowLink[];
  scale?: ValueScale;
  /** Leave out links that close a loop (a sankey must be acyclic). */
  acyclic?: boolean;
}

const linkKey = (l: Pick<FlowLink, 'source' | 'target' | 'pending'>) =>
  `${l.source}→${l.target}${l.pending ? '|p' : ''}`;

/** A link's figure can be drawn: finite and above zero. */
export function validFlow(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Adds up links with the same ends (and the same pending flag), biggest first. */
export function mergeLinks(links: readonly FlowLink[], format: (v: number) => string): CleanLink[] {
  const out = new Map<string, CleanLink>();
  for (const l of links) {
    const key = linkKey(l);
    const hit = out.get(key);
    if (!hit) {
      out.set(key, { ...l, key, display: l.display ?? format(l.value), members: [l] });
      continue;
    }
    hit.value += l.value;
    hit.members.push(l);
    hit.display = format(hit.value);
  }
  return [...out.values()].sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
}

/** Whether `to` can be reached from `from` along `next`. */
function reaches(next: Map<string, string[]>, from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop() ?? '';
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(next.get(id) ?? []));
  }
  return false;
}

/**
 * Splits links (biggest first) into those that keep the graph acyclic and
 * those that would close a loop, so a loop is broken at its smallest link.
 */
export function breakLoops(links: readonly CleanLink[]): { kept: CleanLink[]; loops: CleanLink[] } {
  const next = new Map<string, string[]>();
  const kept: CleanLink[] = [];
  const loops: CleanLink[] = [];
  for (const l of links) {
    if (reaches(next, l.target, l.source)) {
      loops.push(l);
      continue;
    }
    next.set(l.source, [...(next.get(l.source) ?? []), l.target]);
    kept.push(l);
  }
  return { kept, loops };
}

/** Sorts the caller's links into drawable, and left out by reason. */
function sortLinks(input: CleanFlowInput, byId: Map<string, FlowNode>) {
  const leftOut: FlowLeftOut = { figure: [], unknown: [], loops: [] };
  const ok: FlowLink[] = [];
  for (const l of input.links) {
    if (!byId.has(l.source) || !byId.has(l.target)) leftOut.unknown.push(l);
    else if (!validFlow(l.value)) leftOut.figure.push(l);
    else if (l.source === l.target) leftOut.loops.push(l);
    else ok.push(l);
  }
  return { ok, leftOut };
}

/**
 * The drawable flow: valid links between known nodes, merged, loops left
 * out when `acyclic`; the nodes that have a drawn link, in the caller's
 * order; and everything left out, by reason.
 */
export function cleanFlow(input: CleanFlowInput): CleanFlow {
  const byId = new Map(input.nodes.map((n) => [n.id, n]));
  const { ok, leftOut } = sortLinks(input, byId);
  let links = mergeLinks(ok, scaleText(input.scale));
  if (input.acyclic) {
    const split = breakLoops(links);
    links = split.kept;
    leftOut.loops.push(...split.loops.flatMap((l) => l.members));
  }
  const used = new Set(links.flatMap((l) => [l.source, l.target]));
  return { nodes: input.nodes.filter((n) => used.has(n.id)), links, leftOut, byId };
}

/** "Dine-in → UPI", from the node list (an unknown end reads as its id). */
export function linkName(byId: ReadonlyMap<string, { label: string }>, l: FlowLink): string {
  return m.ui_chart_flow_link({
    from: byId.get(l.source)?.label ?? l.source,
    to: byId.get(l.target)?.label ?? l.target,
  });
}

/**
 * The visible line naming every link that was left out and why, or null:
 * "Not drawn (no figure, or below zero): A → B; Not drawn (it would loop
 * back): C → D".
 */
export function flowNote(
  byId: ReadonlyMap<string, { label: string }>,
  leftOut: FlowLeftOut,
): string | null {
  const names = (ls: readonly FlowLink[]) => ls.map((l) => linkName(byId, l)).join(', ');
  const parts = [
    leftOut.figure.length ? m.ui_chart_left_out({ names: names(leftOut.figure) }) : '',
    leftOut.unknown.length ? m.ui_chart_flow_unknown({ names: names(leftOut.unknown) }) : '',
    leftOut.loops.length ? m.ui_chart_flow_loops({ names: names(leftOut.loops) }) : '',
  ].filter(Boolean);
  return parts.length ? parts.join('; ') : null;
}

/** A row of a flow chart's table: one caller link (merged duplicates once). */
export interface FlowRow {
  key: string;
  from: string;
  to: string;
  display: string;
  /** "38% of Dine-in": its share of what left its start. */
  shareText: string;
  pending: boolean;
}

/** Each node's total going out, over the drawn links. */
function outTotals(links: readonly CleanLink[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of links) out.set(l.source, (out.get(l.source) ?? 0) + l.value);
  return out;
}

/** The share of each link in its start's total, as whole percents that add up per start. */
export function shareBySource(links: readonly CleanLink[]): Map<string, string> {
  const bySource = new Map<string, CleanLink[]>();
  for (const l of links) bySource.set(l.source, [...(bySource.get(l.source) ?? []), l]);
  const out = new Map<string, string>();
  for (const group of bySource.values()) {
    const texts = shareTexts(group.map((l) => l.value));
    group.forEach((l, i) => out.set(l.key, texts[i] ?? '0%'));
  }
  return out;
}

/**
 * Every drawn link for the table and the read-out, biggest first, whatever
 * the box size: its ends as the caller named them (`nameOf` marks an end
 * drawn inside "Other"), the figure and the share of its start.
 */
export function flowRows(
  flow: Pick<CleanFlow, 'links' | 'byId'>,
  nameOf: (id: string) => string = (id) => flow.byId.get(id)?.label ?? id,
): FlowRow[] {
  const shares = shareBySource(flow.links);
  return flow.links.map((l) => ({
    key: l.key,
    from: nameOf(l.source),
    to: nameOf(l.target),
    display: l.display,
    shareText: m.ui_chart_share_of({
      pct: shares.get(l.key) ?? '0%',
      label: flow.byId.get(l.source)?.label ?? l.source,
    }),
    pending: !!l.pending,
  }));
}

/** Totals in and out of every node (over the drawn links). */
export function nodeTotals(links: readonly CleanLink[]) {
  const out = outTotals(links);
  const into = new Map<string, number>();
  for (const l of links) into.set(l.target, (into.get(l.target) ?? 0) + l.value);
  return { out, into };
}
