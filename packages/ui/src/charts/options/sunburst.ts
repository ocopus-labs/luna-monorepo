/**
 * The `SunburstChart` option (VIZ-3): two rings of one total, groups inside
 * (category) and their items outside (dish). The inner ring is the groups
 * in full tone, named in the legend beside the chart (`PartLegend`); the
 * outer ring is each group's items as tints of its tone, each named along
 * its slice (radial text, cut with "…" only past the ring's thickness; the
 * full name is in the tooltip and the table).
 *
 * Readable by construction: an item whose slice is too thin for a line of
 * text **at this box size** (`minSliceShare`) goes into its group's grey
 * "Other" slice; past 6 groups the rest are one grey "Other" group. Shares
 * are of the whole. Pure data (`test/chart-options-parts.test.ts`); draws
 * with `hierarchy`.
 */
import { m } from '@ocopus/i18n/messages';
import { tooltipHtml, type ChartSize, type ChartTheme } from '../engine/theme';
import { chartToneVar } from '../tones';
import { touchTooltip } from './cartesian';
import { wrapLabel } from './labels';
import { isOther } from './parts';
import { tileAlpha, type TreemapModel, type TreemapNode } from './treemap';

/** Ring bounds as fractions of the radius. */
export const SUN_INNER = [0.18, 0.4] as const;
export const SUN_OUTER = [0.42, 0.98] as const;
/** Arc a line of 12 px text needs, in px. */
const LINE = 16;

const radiusOf = (size: ChartSize | undefined) =>
  size && size.width > 0 && size.height > 0 ? Math.min(size.width, size.height) / 2 : 0;

/** The share of the whole an outer slice needs to hold one line of text at this size. */
export function minSliceShare(size: ChartSize | undefined): number {
  const r = radiusOf(size);
  if (r <= 0) return 0.03;
  const mid = r * ((SUN_OUTER[0] + SUN_OUTER[1]) / 2);
  return Math.min(0.1, Math.max(0.015, LINE / (2 * Math.PI * mid)));
}

/** Px of text along the outer ring (its thickness, less padding). */
export function outerRoom(size: ChartSize | undefined): number {
  const r = radiusOf(size) || 110;
  return Math.max(24, Math.floor(r * (SUN_OUTER[1] - SUN_OUTER[0]) - 10));
}

const pct = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });
const shareOf = (v: number) => `${pct.format(v * 100 >= 10 ? Math.round(v * 100) : v * 100)}%`;

function toneOf(t: ChartTheme, n: TreemapNode): string {
  return isOther(n) ? t.muted : t.color(chartToneVar(n.tone));
}

/** Two lines where the slice's arc has room for them, else one. */
function sliceLines(share: number, mid: number): number {
  return share * 2 * Math.PI * mid >= LINE * 2 + 2 ? 2 : 1;
}

function sunData(t: ChartTheme, nodes: readonly TreemapNode[], room: number, mid: number) {
  return nodes.map((g) => {
    const c = toneOf(t, g);
    const kids = g.children ?? [];
    return {
      id: g.id,
      name: g.label,
      value: g.value,
      itemStyle: { color: isOther(g) ? t.alpha(c, 0.4) : c },
      children: kids.map((k, i) => ({
        id: `${g.id}/${k.id}`,
        name: k.label,
        value: k.value,
        itemStyle: {
          color: isOther(k) ? t.alpha(t.muted, 0.22) : t.alpha(c, tileAlpha(i, kids.length) + 0.1),
        },
        label: {
          formatter: wrapLabel(t, { text: k.label, room, lines: sliceLines(k.share, mid) }).join(
            '\n',
          ),
          lineHeight: 14,
        },
      })),
    };
  });
}

function index(nodes: readonly TreemapNode[]): Map<string, TreemapNode> {
  const out = new Map<string, TreemapNode>();
  for (const n of nodes) {
    out.set(n.id, n);
    for (const c of n.children ?? []) out.set(`${n.id}/${c.id}`, c);
  }
  return out;
}

export interface SunburstOptionInput {
  model: TreemapModel;
  valueLabel?: string;
}

export function sunburstOption(t: ChartTheme, input: SunburstOptionInput, size?: ChartSize) {
  const all = index(input.model.nodes);
  const room = outerRoom(size);
  const mid = (radiusOf(size) || 110) * ((SUN_OUTER[0] + SUN_OUTER[1]) / 2);
  const valueLabel = input.valueLabel ?? m.ui_chart_value();
  const pc = (f: number) => `${Math.round(f * 100)}%`;
  return {
    ...(t.motion
      ? { animationDuration: 400, animationEasing: 'cubicOut' as const }
      : { animation: false }),
    textStyle: { fontFamily: t.font },
    tooltip: {
      ...touchTooltip(t),
      trigger: 'item' as const,
      formatter: (p: unknown) => {
        const n = all.get((p as { data?: { id?: string } }).data?.id ?? '');
        if (!n) return '';
        const sw = n.parent ? toneOf(t, all.get(n.parent) ?? n) : toneOf(t, n);
        const parent = n.parent ? all.get(n.parent) : undefined;
        const rows = [
          { label: valueLabel, value: n.display, swatch: sw },
          { label: m.ui_chart_share(), value: shareOf(n.share), swatch: sw },
          ...(n.members ?? []).slice(0, 4).map((d) => ({
            label: d.label,
            value: d.display,
            swatch: t.alpha(t.muted, 0.25),
          })),
        ];
        const more = (n.members?.length ?? 0) - 4;
        if (more > 0)
          rows.push({ label: m.ui_chart_more({ count: more }), value: '', swatch: 'transparent' });
        return tooltipHtml(parent ? `${parent.label} › ${n.label}` : n.label, rows);
      },
    },
    series: [
      {
        type: 'sunburst',
        center: ['50%', '50%'],
        radius: ['0%', '100%'],
        startAngle: 90,
        // Already sorted by the model; keep it (colour follows the item).
        sort: null,
        nodeClick: false,
        itemStyle: { borderColor: t.background, borderWidth: 1.5, borderRadius: 3 },
        emphasis: { focus: 'ancestor' },
        levels: [
          {},
          {
            r0: pc(SUN_INNER[0]),
            r: pc(SUN_INNER[1]),
            label: { show: false },
          },
          {
            r0: pc(SUN_OUTER[0]),
            r: pc(SUN_OUTER[1]),
            label: {
              show: true,
              rotate: 'radial',
              color: t.foreground,
              fontSize: 12,
              fontFamily: t.font,
              minAngle: 0,
            },
          },
        ],
        data: sunData(t, input.model.nodes, room, mid),
      },
    ],
  };
}
