/**
 * A measured scene drawn by the `custom` series (VIZ-5): the grid charts
 * (MatrixHeatmap, CalendarHeatmap, GanttChart) lay out every cell, bar,
 * label and rule in CSS px **before** drawing (the VIZ-4 measure-then-draw
 * rule), so no label is ever placed where ECharts would hide it on a
 * collision, and the box can grow to fit. This module turns that layout into
 * an ECharts option: one series of interactive marks (tooltip on hover and
 * tap) and one silent series of text and rules. Fills are symbolic until
 * the theme resolves them, so the layout stays pure data.
 *
 * Pure data, no runtime: `test/chart-options-time.test.ts`.
 */
import { tooltipHtml, type ChartTheme, type TooltipRow } from '../engine/theme';
import { toneFill, type ChartAccent } from '../engine/theme-kit';
import { touchTooltip } from './cartesian';
import { introMotion } from './shared';

/** A length or position in CSS px. */
export type Px = number;
/** Width in px of a text at the 12 px chart font (`ChartTheme.textWidth`, `pageTextWidth`). */
export type TextWidth = (text: string) => Px;

/** Cuts one line to `room` px with "…" (the full text is in the tooltip and the table). */
export function clipText(tw: TextWidth, text: string, room: Px): string {
  if (tw(text) <= room) return text;
  let cut = text;
  while (cut.length > 1 && tw(`${cut}…`) > room) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/** How a mark is filled, resolved with the theme at draw time. */
export type SceneFill =
  /** `tone` at `alpha` (a sequential ramp step). */
  | { kind: 'tone'; tone: ChartAccent; alpha: number }
  /** hatched in `tone` ("not yet", archetypes §0.3). */
  | { kind: 'hatch'; tone: ChartAccent | 'border' }
  /** the soft status fill (sold out: `destructive-soft`). */
  | { kind: 'soft'; status: 'destructive' | 'warning' | 'success' }
  /** the quiet "no figure" grey. */
  | { kind: 'muted' }
  /** nothing inside, a dashed outline (closed). */
  | { kind: 'outline' };

export interface SceneMark {
  x: number;
  y: number;
  w: number;
  h: number;
  fill: SceneFill;
  /** The tooltip of this mark (title + rows), shown on hover and on tap. */
  tip: { title: string; rows: TooltipRow[] };
  /** Caller id, passed to `onItemClick`. */
  id?: string;
  /** Ring it in the page's ink (the selected cell). */
  ring?: boolean;
  radius?: number;
}

export type TextInk = 'muted' | 'foreground' | 'onFill' | 'softInk';

export interface SceneText {
  x: number;
  y: number;
  text: string;
  ink: TextInk;
  align?: 'left' | 'center' | 'right';
  baseline?: 'top' | 'middle' | 'bottom';
  /** Radians, anticlockwise (−π/4 is a label reading up to the right). */
  rotate?: number;
  size?: number;
  weight?: 'normal' | 'bold';
  /** For `softInk`: which soft status pair. */
  status?: 'destructive' | 'warning' | 'success';
}

export interface SceneRule {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  dashed?: boolean;
  /** Draw in the page's ink (the "now" line) instead of the quiet border. */
  strong?: boolean;
}

export interface Scene {
  width: number;
  height: number;
  marks: SceneMark[];
  texts: SceneText[];
  rules: SceneRule[];
}

/** The resolved canvas fill of a mark. */
export function sceneFill(t: ChartTheme, f: SceneFill): unknown {
  switch (f.kind) {
    case 'tone':
      return t.alpha(t.color(toneFill(f.tone)), f.alpha);
    case 'hatch': {
      // `border`: the quiet "not sold" hatch, in muted ink so it reads on both themes.
      if (f.tone === 'border') return t.hatch(t.muted, { base: 0.04, stripe: 0.35 });
      return t.hatch(t.color(toneFill(f.tone)), { base: 0.15, stripe: 0.7 });
    }
    case 'soft':
      return t.color(`var(--${f.status}-soft)`);
    case 'muted':
      return t.alpha(t.muted, 0.12);
    default:
      return 'transparent';
  }
}

function inkOf(t: ChartTheme, s: SceneText): string {
  if (s.ink === 'foreground') return t.foreground;
  if (s.ink === 'onFill') return t.background;
  if (s.ink === 'softInk') return t.color(`var(--${s.status ?? 'destructive'}-soft-foreground)`);
  return t.muted;
}

/** The ink a value label needs on a tone at `alpha`: the page colour on a strong fill. */
export function inkOn(alpha: number): TextInk {
  return alpha >= 0.62 ? 'onFill' : 'foreground';
}

interface RenderParams {
  dataIndex: number;
}

function markElement(t: ChartTheme, m: SceneMark) {
  const outline = m.fill.kind === 'outline';
  return {
    type: 'rect',
    shape: { x: m.x, y: m.y, width: m.w, height: m.h, r: m.radius ?? 3 },
    style: {
      fill: sceneFill(t, m.fill),
      stroke: m.ring ? t.foreground : outline ? t.alpha(t.muted, 0.5) : undefined,
      lineWidth: m.ring ? 2 : outline ? 1 : 0,
      lineDash: outline && !m.ring ? [3, 2] : undefined,
    },
    emphasis: { style: { stroke: t.foreground, lineWidth: 1.5 } },
  };
}

function textElement(t: ChartTheme, s: SceneText) {
  return {
    type: 'text',
    x: s.x,
    y: s.y,
    rotation: s.rotate ?? 0,
    silent: true,
    style: {
      text: s.text,
      fill: inkOf(t, s),
      font: `${s.weight === 'bold' ? '600 ' : ''}${s.size ?? 12}px ${t.font}`,
      align: s.align ?? 'left',
      verticalAlign: s.baseline ?? 'middle',
    },
  };
}

function ruleElement(t: ChartTheme, r: SceneRule) {
  return {
    type: 'line',
    silent: true,
    shape: { x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2 },
    style: {
      stroke: r.strong ? t.foreground : t.alpha(t.border, 0.8),
      lineWidth: 1,
      lineDash: r.dashed ? [3, 3] : undefined,
    },
  };
}

/** A silent layer of rules and text (no tooltip, never hit). */
function layer(children: unknown[]) {
  return {
    type: 'custom',
    coordinateSystem: 'none',
    silent: true,
    tooltip: { show: false },
    data: [{ value: [0] }],
    renderItem: () => ({ type: 'group', children }),
  };
}

/**
 * The ECharts option for a measured scene: quiet rules under the marks,
 * the marks (series 1, the only one with a tooltip), then the text and the
 * strong rules ("now") on top.
 */
export function sceneOption(t: ChartTheme, scene: Scene) {
  const { marks } = scene;
  const quiet = scene.rules.filter((r) => !r.strong);
  const strong = scene.rules.filter((r) => r.strong);
  return {
    ...introMotion(t),
    tooltip: {
      ...touchTooltip(t),
      trigger: 'item' as const,
      formatter: (p: { seriesIndex?: number; dataIndex?: number }) => {
        if (p.seriesIndex !== MARKS) return '';
        const m = marks[p.dataIndex ?? -1];
        return m ? tooltipHtml(m.tip.title, m.tip.rows) : '';
      },
    },
    series: [
      layer(quiet.map((r) => ruleElement(t, r))),
      {
        type: 'custom',
        coordinateSystem: 'none',
        data: marks.map((m, i) => ({ id: m.id ?? String(i), value: [i] })),
        renderItem: (params: RenderParams) => {
          const m = marks[params.dataIndex];
          return m ? markElement(t, m) : null;
        },
      },
      layer([
        ...strong.map((r) => ruleElement(t, r)),
        ...scene.texts.map((s) => textElement(t, s)),
      ]),
    ],
  };
}

/** The index of the marks series in `sceneOption`. */
export const MARKS = 1;

/** The same fill for a markup swatch (the scale legend): a CSS background, or the hatch class. */
export function sceneFillCss(f: SceneFill): { background?: string; hatch?: string } {
  switch (f.kind) {
    case 'tone':
      return {
        background: `color-mix(in oklab, ${toneFill(f.tone)} ${Math.round(f.alpha * 100)}%, transparent)`,
      };
    case 'hatch':
      return {
        hatch:
          f.tone === 'border'
            ? 'color-mix(in oklab, var(--muted-foreground) 45%, transparent)'
            : toneFill(f.tone),
      };
    case 'soft':
      return { background: `var(--${f.status}-soft)` };
    case 'muted':
      return { background: 'color-mix(in oklab, var(--muted-foreground) 12%, transparent)' };
    default:
      return {};
  }
}
