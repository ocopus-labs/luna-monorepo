/**
 * The `FunnelChart` option (VIZ-3): ordered steps that narrow (menu views →
 * added to cart → checkout → paid), drawn in the caller's order (a funnel is
 * never sorted), one tone fading step by step (an ordinal ramp, not a
 * rainbow). Each step keeps a minimum width so a step of zero is still
 * seen; the names and the conversion between steps are markup beside the
 * shape (`FunnelChart`), aligned row by row, so nothing is drawn inside a
 * shape too thin to hold it. Pure data (`test/chart-options-parts.test.ts`);
 * draws with the `radial` part.
 */
import { m } from '@ocopus/i18n/messages';
import { tooltipHtml, type ChartTheme } from '../engine/theme';
import { toneFill, type ChartAccent } from '../engine/theme-kit';
import { touchTooltip } from './cartesian';
import { validPart } from './parts';

export interface FunnelStep {
  id: string;
  label: string;
  /** The count (or figure) at this step. */
  value: number;
  /** Preformatted ("1,240 visits"). */
  display: string;
}

/** A step with its conversion figures. */
export interface FunnelRow extends FunnelStep {
  /** Share of the step before (null for the first). */
  fromPrevious: number | null;
  /** Share of the first step. */
  ofFirst: number;
  fromPreviousText: string | null;
  ofFirstText: string;
}

/** Row height in px (two to three lines of text) and the gap the shape keeps between steps. */
export const FUNNEL_ROW = 56;
export const FUNNEL_GAP = 2;

const pct = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });

/** "62%", "0.4%", "<0.1%" for a sliver, "—" when the base is zero. */
export function percentText(share: number | null): string {
  if (share === null || !Number.isFinite(share)) return '—';
  const v = share * 100;
  if (v > 0 && v < 0.1) return '<0.1%';
  return `${pct.format(v >= 10 ? Math.round(v) : v)}%`;
}

/** One step's conversion from the step before (`prev`, null for the first) and from the first. */
function funnelRow(s: FunnelStep, prev: number | null, first: number): FunnelRow {
  // After a step of zero there is nothing to keep: no conversion is said.
  const fromPrevious = prev && prev > 0 ? s.value / prev : null;
  const ofFirst = first > 0 ? s.value / first : 0;
  return {
    ...s,
    fromPrevious,
    ofFirst,
    fromPreviousText: fromPrevious === null ? null : percentText(fromPrevious),
    ofFirstText: percentText(first > 0 ? ofFirst : null),
  };
}

/** The valid steps (a finite figure ≥ 0), in order, with their conversion. */
export function funnelRows(steps: readonly FunnelStep[]): {
  rows: FunnelRow[];
  leftOut: FunnelStep[];
} {
  const valid = steps.filter((s) => validPart(s.value));
  const first = valid[0]?.value ?? 0;
  const rows = valid.map((s, i) => funnelRow(s, i > 0 ? (valid[i - 1]?.value ?? 0) : null, first));
  return { rows, leftOut: steps.filter((s) => !validPart(s.value)) };
}

/** The ordinal ramp: the first step full, each later one a little fainter (never below 45 %). */
export function funnelAlpha(index: number, count: number): number {
  if (count <= 1) return 1;
  return +(1 - (0.55 * index) / (count - 1)).toFixed(3);
}

export interface FunnelOptionInput {
  rows: readonly FunnelRow[];
  tone?: ChartAccent;
  valueLabel?: string;
}

export function funnelOption(t: ChartTheme, input: FunnelOptionInput) {
  const c = t.color(toneFill(input.tone ?? 1));
  const n = input.rows.length;
  const valueLabel = input.valueLabel ?? m.ui_chart_value();
  return {
    ...(t.motion
      ? { animationDuration: 400, animationEasing: 'cubicOut' as const }
      : { animation: false }),
    textStyle: { fontFamily: t.font },
    tooltip: {
      ...touchTooltip(t),
      trigger: 'item' as const,
      formatter: (p: unknown) => {
        const id = (p as { data?: { id?: string } }).data?.id;
        const r = input.rows.find((x) => x.id === id);
        if (!r) return '';
        const sw = c;
        const rows = [{ label: valueLabel, value: r.display, swatch: sw }];
        if (r.fromPreviousText)
          rows.push({ label: m.ui_chart_conversion(), value: r.fromPreviousText, swatch: sw });
        rows.push({ label: m.ui_chart_overall(), value: r.ofFirstText, swatch: sw });
        return tooltipHtml(r.label, rows);
      },
    },
    series: [
      {
        type: 'funnel',
        sort: 'none',
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        width: '100%',
        // A step of zero stays a visible sliver; the figures say the rest.
        min: 0,
        max: Math.max(1, ...input.rows.map((r) => r.value)),
        minSize: '6%',
        maxSize: '100%',
        gap: FUNNEL_GAP,
        funnelAlign: 'center',
        label: { show: false },
        labelLine: { show: false },
        itemStyle: { borderWidth: 0 },
        emphasis: { label: { show: false }, itemStyle: { color: c } },
        data: input.rows.map((r, i) => ({
          id: r.id,
          name: r.label,
          value: r.value,
          itemStyle: { color: t.alpha(c, funnelAlpha(i, n)) },
        })),
      },
    ],
  };
}
