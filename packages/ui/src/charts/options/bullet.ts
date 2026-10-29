/**
 * The `BulletChart` option (VIZ-3, after Stephen Few): one or more rows,
 * each a figure against its target on one shared axis (sales to target by
 * outlet, food cost against its ceiling). Per row: optional qualitative
 * bands as grey steps behind (their meaning in the legend), the figure as a
 * thin bar (lime once it reached the target, else one tone), and the target
 * as a short dark tick across it. The row's name and its share of the
 * target are the axis label (wrapped, never hidden), so no figure is
 * drawn where it could collide with the tick. Pure data
 * (`test/chart-options-parts.test.ts`); draws with `cartesian` + `scatter`.
 */
import { m } from '@ocopus/i18n/messages';
import { tooltipHtml, type ChartSize, type ChartTheme } from '../engine/theme';
import { toneFill, type ChartAccent } from '../engine/theme-kit';
import { touchTooltip } from './cartesian';
import { ratioText } from './gauge';
import { wrapLabel } from './labels';
import { scaleAxis, type ValueScale } from './scale';

export interface BulletRow {
  id: string;
  label: string;
  value: number;
  target: number;
  display: string;
  targetDisplay: string;
  /** Band edges in the row's unit, ascending ("poor up to", "fair up to", …). */
  bands?: readonly number[];
}

export interface BulletModelRow extends BulletRow {
  ratio: number | null;
  ratioText: string;
  reached: boolean;
}

/** Row height in px (two lines of label + air). */
export const BULLET_ROW = 44;
/** Most band steps (greys stay apart). */
const MAX_BANDS = 3;

export function bulletRows(rows: readonly BulletRow[]): BulletModelRow[] {
  return rows.map((r) => {
    const ok = Number.isFinite(r.value) && Number.isFinite(r.target) && r.target > 0;
    const ratio = ok ? r.value / r.target : null;
    return { ...r, ratio, ratioText: ratioText(ratio), reached: ratio !== null && ratio >= 1 };
  });
}

/** Band alphas, darkest first (the worst range): grey steps that stay apart. */
export function bandAlpha(i: number): number {
  return +(0.34 - i * 0.1).toFixed(2);
}

/** The steps of a row's bands as stacked segments: [width of band 0, band 1, …]. */
export function bandSegments(bands: readonly number[] | undefined): number[] {
  const edges = [...(bands ?? [])]
    .filter((b) => Number.isFinite(b) && b > 0)
    .sort((a, b) => a - b)
    .slice(0, MAX_BANDS);
  return edges.map((e, i) => e - (i > 0 ? (edges[i - 1] ?? 0) : 0));
}

export interface BulletOptionInput {
  rows: readonly BulletModelRow[];
  scale?: ValueScale;
  tone?: ChartAccent;
}

function nameRoom(size?: ChartSize): number {
  const w = size && size.width > 0 ? size.width : 480;
  return Math.max(72, Math.min(180, Math.floor(w * 0.3)));
}

function bulletTooltip(t: ChartTheme, rows: readonly BulletModelRow[], c: string, lime: string) {
  return {
    ...touchTooltip(t),
    trigger: 'axis' as const,
    axisPointer: { type: 'shadow' as const, shadowStyle: { color: t.alpha(t.muted, 0.08) } },
    formatter: (items: unknown) => {
      const i = (items as { dataIndex: number }[])[0]?.dataIndex ?? -1;
      const r = rows[i];
      if (!r) return '';
      const sw = r.reached ? lime : c;
      return tooltipHtml(r.label, [
        { label: m.ui_chart_actual(), value: r.display, swatch: sw },
        { label: m.ui_chart_target(), value: r.targetDisplay, swatch: t.foreground },
        { label: m.ui_chart_share(), value: r.ratioText, swatch: sw },
      ]);
    },
  };
}

export function bulletOption(t: ChartTheme, input: BulletOptionInput, size?: ChartSize) {
  const rows = input.rows;
  const c = t.color(toneFill(input.tone ?? 3));
  const lime = t.color(toneFill('primary'));
  const room = nameRoom(size);
  const segs = rows.map((r) => bandSegments(r.bands));
  const steps = Math.max(0, ...segs.map((s) => s.length));
  const top = Math.max(
    1,
    ...rows.flatMap((r) =>
      [r.value, r.target, ...(r.bands ?? [])].filter((v) => Number.isFinite(v)),
    ),
  );
  const markH = Math.round(BULLET_ROW * 0.5);
  const bands = Array.from({ length: steps }, (_, k) => ({
    type: 'bar',
    stack: 'bands',
    silent: true,
    barWidth: '62%',
    itemStyle: { color: t.alpha(t.muted, bandAlpha(k)), borderRadius: 0 },
    data: segs.map((s) => s[k] ?? 0),
    z: 1,
  }));
  return {
    ...(t.motion
      ? { animationDuration: 400, animationEasing: 'cubicOut' as const }
      : { animation: false }),
    textStyle: { fontFamily: t.font },
    grid: {
      left: 0,
      right: 16,
      top: 4,
      bottom: 0,
      outerBoundsMode: 'same',
      outerBoundsContain: 'axisLabel',
    },
    xAxis: { ...scaleAxis(t, input.scale), max: top },
    // Two category axes over the same rows: the bands on the first, the
    // thin figure bar on the second, so each is centred in its row.
    yAxis: [
      {
        type: 'category' as const,
        inverse: true,
        data: rows.map((r) => r.id),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          interval: 0,
          hideOverlap: false,
          margin: 12,
          lineHeight: 15,
          formatter: (id: string) => {
            const r = rows.find((x) => x.id === id);
            if (!r) return '';
            const name = wrapLabel(t, { text: r.label, room, lines: 2 }).join('\n');
            return `{n|${name}}\n{p|${m.ui_chart_of_target({ pct: r.ratioText })}}`;
          },
          rich: {
            n: {
              color: t.foreground,
              fontSize: 12,
              fontFamily: t.font,
              align: 'right' as const,
              lineHeight: 15,
            },
            p: {
              color: t.muted,
              fontSize: 12,
              fontFamily: t.font,
              align: 'right' as const,
              lineHeight: 15,
            },
          },
        },
      },
      {
        type: 'category' as const,
        inverse: true,
        data: rows.map((r) => r.id),
        show: false,
      },
    ],
    tooltip: bulletTooltip(t, rows, c, lime),
    series: [
      ...bands,
      {
        type: 'bar',
        yAxisIndex: 1,
        barWidth: '26%',
        z: 3,
        itemStyle: { borderRadius: [0, 3, 3, 0] },
        data: rows.map((r) => ({
          value: Number.isFinite(r.value) ? Math.max(0, r.value) : 0,
          itemStyle: { color: r.reached ? lime : c },
        })),
      },
      {
        type: 'scatter',
        symbol: 'rect',
        symbolSize: [3, markH],
        z: 4,
        silent: true,
        itemStyle: { color: t.foreground },
        data: rows
          .map((r, i) => (Number.isFinite(r.target) && r.target > 0 ? [r.target, i] : null))
          .filter(Boolean),
      },
    ],
  };
}
