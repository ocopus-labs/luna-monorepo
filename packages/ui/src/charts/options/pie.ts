/**
 * The `PieChart` / `DonutChart` option (VIZ-3): the grouped parts from
 * `./parts` (sorted, at most 6 with "Other"), as slices from 12 o'clock
 * clockwise, biggest first. No labels on the canvas: every slice is named in
 * the legend beside it (`PartLegend`), so nothing can collide or be hidden.
 * Slices are separated by a gap of the page colour; a donut's ends are
 * rounded. Tapping a slice shows the tooltip card (figure, share; "Other"
 * lists what it holds). Pure data (`test/chart-options-parts.test.ts`);
 * draws with the `radial` part.
 */
import { m } from '@ocopus/i18n/messages';
import { tooltipHtml, type ChartTheme, type TooltipRow } from '../engine/theme';
import { gapBorder } from '../engine/theme-kit';
import { chartToneVar } from '../tones';
import { touchTooltip } from './cartesian';
import { isOther, type PartSlice } from './parts';

export interface PieOptionInput {
  slices: readonly PartSlice[];
  /** A donut: the ring leaves the centre for the total. */
  hole?: boolean;
  /** Column name of the figure in the tooltip (default "Value"). */
  valueLabel?: string;
}

/** Inner and outer radius, as ECharts percentages of the box. */
export const DONUT_RADIUS = ['66%', '96%'] as const;
export const PIE_RADIUS = ['0%', '96%'] as const;
/** At most this many names of "Other"'s items in its tooltip. */
const OTHER_NAMES = 4;

/** The solid colour of a part: its tone, or a quiet grey for "Other" (swatches, text). */
export function sliceColour(t: ChartTheme, s: Pick<PartSlice, 'id' | 'tone'>): string {
  if (isOther(s)) return t.alpha(t.muted, 0.4);
  return t.color(chartToneVar(s.tone));
}

/** The canvas fill of a part: its colour, hatched when it is pending ("not yet"). */
export function sliceFill(t: ChartTheme, s: Pick<PartSlice, 'id' | 'tone' | 'pending'>) {
  const c = sliceColour(t, s);
  return s.pending ? t.hatch(c, { base: 0.25 }) : c;
}

/** Tooltip rows of a part: its figure and share; "Other" names its biggest items. */
export function sliceTooltipRows(
  t: ChartTheme,
  s: PartSlice,
  valueLabel: string = m.ui_chart_value(),
): TooltipRow[] {
  const swatch = sliceColour(t, s);
  const hatched = s.pending;
  const rows: TooltipRow[] = [
    { label: valueLabel, value: s.display, swatch, hatched },
    { label: m.ui_chart_share(), value: s.shareText, swatch, hatched },
  ];
  if (!s.members) return rows;
  const named = s.members.slice(0, OTHER_NAMES).map((d) => ({
    label: d.label,
    value: d.display,
    swatch: t.alpha(t.muted, 0.25),
  }));
  const more = s.members.length - named.length;
  const tail =
    more > 0 ? [{ label: m.ui_chart_more({ count: more }), value: '', swatch: 'transparent' }] : [];
  return [...rows, ...named, ...tail];
}

/** An item tooltip over the slices, found by the data item's id. */
export function sliceTooltip(t: ChartTheme, slices: readonly PartSlice[], valueLabel?: string) {
  return {
    ...touchTooltip(t),
    trigger: 'item' as const,
    formatter: (p: unknown) => {
      const id = (p as { data?: { id?: string } }).data?.id;
      const s = slices.find((x) => x.id === id);
      return s ? tooltipHtml(s.label, sliceTooltipRows(t, s, valueLabel)) : '';
    },
  };
}

export function pieOption(t: ChartTheme, input: PieOptionInput) {
  const hole = input.hole ?? false;
  const many = input.slices.length > 1;
  return {
    ...(t.motion
      ? { animationDuration: 400, animationEasing: 'cubicOut' as const }
      : { animation: false }),
    textStyle: { fontFamily: t.font },
    tooltip: sliceTooltip(t, input.slices, input.valueLabel),
    series: [
      {
        type: 'pie',
        radius: [...(hole ? DONUT_RADIUS : PIE_RADIUS)],
        center: ['50%', '50%'],
        startAngle: 90,
        clockwise: true,
        // Already sorted by groupParts; keep that order (colour follows the item).
        sort: false,
        // The 1 px page-colour gap, plus a small angular gap on a ring.
        padAngle: hole && many ? 1.2 : 0,
        minAngle: 2,
        avoidLabelOverlap: false,
        label: { show: false },
        labelLine: { show: false },
        itemStyle: {
          ...gapBorder(t, many ? 1 : 0),
          borderRadius: hole ? 4 : 2,
        },
        emphasis: { scale: true, scaleSize: 4, label: { show: false } },
        data: input.slices.map((s) => ({
          id: s.id,
          name: s.label,
          value: s.value,
          itemStyle: { color: sliceFill(t, s) },
        })),
      },
    ],
  };
}
