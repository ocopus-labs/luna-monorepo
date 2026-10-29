/**
 * The `RadialBar` option (VIZ-3): a few items against their own targets as
 * concentric rings (outlets against their sales targets, stations against
 * their ticket goal). Each ring runs 270° for 100 % of its target on a
 * faint track and stops there: the open quarter stays clear for the names,
 * and a ring past its target is lime with its share ("107%") in words. Rings
 * below target are one tone; rings that reached it are lime, and the legend
 * says so. Every ring is named, with its share, in the open quarter at its
 * start; names are cut with "…" only past that room (the full name is in
 * the tooltip and the table). Pure data (`test/chart-options-parts.test.ts`);
 * draws with `cartesian` (bars) + `radial` (polar).
 */
import { m } from '@ocopus/i18n/messages';
import { tooltipHtml, type ChartSize, type ChartTheme } from '../engine/theme';
import { toneFill, type ChartAccent } from '../engine/theme-kit';
import { touchTooltip } from './cartesian';
import { ratioText } from './gauge';
import { wrapLabel } from './labels';

export interface RadialBarItem {
  id: string;
  label: string;
  value: number;
  /** This item's target (> 0). */
  target: number;
  display: string;
  targetDisplay: string;
}

export interface RadialBarRow extends RadialBarItem {
  /** value / target, or null without a valid target. */
  ratio: number | null;
  ratioText: string;
  reached: boolean;
}

/** 100 % of a target is this much of a turn (a ring never goes past it). */
export const SWEEP = 270;
/** Most rings that stay readable. */
export const MAX_RINGS = 6;

export function radialRows(items: readonly RadialBarItem[]): RadialBarRow[] {
  return items.slice(0, MAX_RINGS).map((d) => {
    const ok = Number.isFinite(d.value) && Number.isFinite(d.target) && d.target > 0;
    const ratio = ok ? Math.max(0, d.value) / d.target : null;
    return { ...d, ratio, ratioText: ratioText(ratio), reached: ratio !== null && ratio >= 1 };
  });
}

/** Px of room for a ring's name in the open quarter at this box size. */
function nameRoom(size?: ChartSize): number {
  const r = size && size.width > 0 ? Math.min(size.width, size.height) / 2 : 120;
  return Math.max(48, Math.floor(r - 20));
}

export interface RadialBarOptionInput {
  rows: readonly RadialBarRow[];
  tone?: ChartAccent;
}

export function radialBarOption(t: ChartTheme, input: RadialBarOptionInput, size?: ChartSize) {
  const c = t.color(toneFill(input.tone ?? 3));
  const lime = t.color(toneFill('primary'));
  const rows = input.rows;
  const room = nameRoom(size);
  // 100 % = SWEEP degrees, so the axis max (one full turn) is 360/SWEEP of 100.
  const turn = (100 * 360) / SWEEP;
  return {
    ...(t.motion
      ? { animationDuration: 500, animationEasing: 'cubicOut' as const }
      : { animation: false }),
    textStyle: { fontFamily: t.font },
    polar: { radius: ['26%', '96%'], center: ['50%', '50%'] },
    angleAxis: {
      type: 'value' as const,
      min: 0,
      max: turn,
      startAngle: 90,
      clockwise: true,
      show: false,
    },
    radiusAxis: {
      type: 'category' as const,
      // The outermost ring is the first item.
      data: rows.map((r) => r.id).reverse(),
      axisLine: { show: false },
      axisTick: { show: false },
      z: 10,
      axisLabel: {
        interval: 0,
        hideOverlap: false,
        margin: 8,
        align: 'right' as const,
        color: t.foreground,
        fontSize: 12,
        fontFamily: t.font,
        formatter: (id: string) => {
          const r = rows.find((x) => x.id === id);
          if (!r) return '';
          const name = wrapLabel(t, {
            text: r.label,
            room: room - t.textWidth(` ${r.ratioText}`),
            lines: 1,
          })[0];
          return `${name} {p|${r.ratioText}}`;
        },
        rich: { p: { color: t.muted, fontSize: 12, fontFamily: t.font } },
      },
    },
    tooltip: {
      ...touchTooltip(t),
      trigger: 'item' as const,
      formatter: (p: unknown) => {
        const id = (p as { data?: { id?: string } }).data?.id;
        const r = rows.find((x) => x.id === id);
        if (!r) return '';
        const sw = r.reached ? lime : c;
        return tooltipHtml(r.label, [
          { label: m.ui_chart_actual(), value: r.display, swatch: sw },
          { label: m.ui_chart_target(), value: r.targetDisplay, swatch: t.muted },
          { label: m.ui_chart_share(), value: r.ratioText, swatch: sw },
        ]);
      },
    },
    series: [
      {
        type: 'bar',
        coordinateSystem: 'polar',
        roundCap: true,
        barWidth: '58%',
        showBackground: true,
        backgroundStyle: { color: t.alpha(t.muted, 0.12) },
        data: [...rows].reverse().map((r) => ({
          id: r.id,
          // Capped at 100 %: the open quarter stays clear for the names; the label says 107 %.
          value: Math.min(100, (r.ratio ?? 0) * 100),
          itemStyle: { color: r.reached ? lime : c },
        })),
      },
    ],
  };
}
