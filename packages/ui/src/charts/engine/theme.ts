/**
 * The EvilCharts visual language for ECharts (see ../NOTICE.md): the series
 * colours are our `chart-*` / status tokens read from computed CSS (canvas
 * can't use `var()`), the grid is dashed `border` at half strength, axes
 * have no rule and no tick marks, labels are `text-xs` `muted-foreground`,
 * the ghost and pending data are hatched in the same tone, and the tooltip is
 * the EvilCharts card (token classes, so light/dark follow the page).
 *
 * Nothing here imports the ECharts runtime: option objects are plain data,
 * so this module stays out of the lazily loaded engine chunk.
 */

import { textMeasure } from './text-measure';

/** What an option builder gets: resolved token colours and drawing helpers. */
export interface ChartTheme {
  /** A CSS colour (`var(--chart-3)`) resolved to `rgba(…)` for the canvas. */
  color(css: string): string;
  /** `rgba` of a resolved colour at `alpha`. */
  alpha(resolved: string, alpha: number): string;
  /** EvilCharts hatch: thin full-tone stripes on a faint fill, same tone. */
  hatch(resolved: string, opts?: HatchOptions): PatternFill | string;
  /** EvilCharts dotted texture (the open tail of a trend). */
  dots(resolved: string): PatternFill | string;
  foreground: string;
  muted: string;
  border: string;
  background: string;
  font: string;
  /** False when the OS asks for reduced motion: draw without animating. */
  motion: boolean;
  /** Width in CSS px of `text` as a 12 px axis label (label fitting). */
  textWidth(text: string): number;
}

/** The chart box, for builders whose layout depends on room (label fitting). */
export interface ChartSize {
  width: number;
  height: number;
}

export interface HatchOptions {
  /** Alpha of the fill behind the stripes. */
  base?: number;
  /** Alpha of the stripes. */
  stripe?: number;
  /** Stripe period and width, in CSS px. */
  period?: number;
  width?: number;
  /** Radians; EvilCharts bars use −45°. */
  angle?: number;
}

/** A zrender image pattern (the canvas fill ECharts accepts as a colour). */
export interface PatternFill {
  image: HTMLCanvasElement;
  repeat: 'repeat';
  rotation: number;
  scaleX: number;
  scaleY: number;
}

const RGBA = /^rgba?\(([^)]+)\)$/;

function parseRgba(c: string): [number, number, number, number] | null {
  const m = RGBA.exec(c.trim());
  if (!m?.[1]) return null;
  const p = m[1]
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map(Number);
  if (p.length < 3 || p.some((n) => Number.isNaN(n))) return null;
  return [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 1];
}

/** `rgba` of a resolved colour at `alpha` (multiplied into its own alpha). */
export function withAlpha(resolved: string, alpha: number): string {
  const p = parseRgba(resolved);
  return p ? `rgba(${p[0]},${p[1]},${p[2]},${+(p[3] * alpha).toFixed(3)})` : resolved;
}

/**
 * Reads the page's tokens through a probe element inside the chart (so a
 * scoped `[data-palette]` applies) and normalises every colour to `rgba()`
 * through a 1×1 canvas: computed values are `oklch(…)`, which zrender's
 * colour maths doesn't parse.
 */
export function createTheme(host: HTMLElement): ChartTheme {
  const probe = document.createElement('span');
  probe.style.display = 'none';
  const px = document.createElement('canvas');
  px.width = px.height = 1;
  const ctx = px.getContext('2d', { willReadFrequently: true });
  const cache = new Map<string, string>();

  const toRgba = (computed: string): string => {
    if (parseRgba(computed) || !ctx) return computed;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = computed;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return `rgba(${r},${g},${b},${+((a ?? 255) / 255).toFixed(3)})`;
  };
  const color = (css: string): string => {
    const hit = cache.get(css);
    if (hit) return hit;
    probe.style.color = '';
    probe.style.color = css;
    if (!probe.isConnected) host.appendChild(probe);
    const out = toRgba(getComputedStyle(probe).color);
    probe.remove();
    cache.set(css, out);
    return out;
  };
  const alpha = withAlpha;
  const dpr = Math.max(1, Math.round(globalThis.devicePixelRatio || 1));
  const patterns = new Map<string, PatternFill>();

  // A tile of vertical stripes at device resolution, rotated by the pattern
  // transform: crisp on 2× screens and seamless at any angle.
  const hatch = (resolved: string, o: HatchOptions = {}): PatternFill | string => {
    const { base = 0.3, stripe = 1, period = 5, width = 1.5, angle = -Math.PI / 4 } = o;
    const key = `h|${resolved}|${base}|${stripe}|${period}|${width}|${angle}`;
    const hit = patterns.get(key);
    if (hit) return hit;
    const tile = document.createElement('canvas');
    tile.width = Math.round(period * dpr);
    tile.height = dpr;
    const t = tile.getContext('2d');
    if (!t) return alpha(resolved, base);
    t.fillStyle = alpha(resolved, base);
    t.fillRect(0, 0, tile.width, tile.height);
    t.clearRect(0, 0, Math.round(width * dpr), tile.height);
    t.fillStyle = alpha(resolved, stripe);
    t.fillRect(0, 0, Math.round(width * dpr), tile.height);
    const fill: PatternFill = {
      image: tile,
      repeat: 'repeat',
      rotation: angle,
      scaleX: 1 / dpr,
      scaleY: 1 / dpr,
    };
    patterns.set(key, fill);
    return fill;
  };
  const dots = (resolved: string): PatternFill | string => {
    const key = `d|${resolved}`;
    const hit = patterns.get(key);
    if (hit) return hit;
    const tile = document.createElement('canvas');
    tile.width = tile.height = 6 * dpr;
    const t = tile.getContext('2d');
    if (!t) return alpha(resolved, 0.1);
    t.fillStyle = alpha(resolved, 0.5);
    t.beginPath();
    t.arc(4 * dpr, 4 * dpr, 0.6 * dpr, 0, Math.PI * 2);
    t.fill();
    const fill: PatternFill = {
      image: tile,
      repeat: 'repeat',
      rotation: 0,
      scaleX: 1 / dpr,
      scaleY: 1 / dpr,
    };
    patterns.set(key, fill);
    return fill;
  };

  const font = getComputedStyle(host).fontFamily || 'sans-serif';
  const textWidth = textMeasure({ ctx, font });
  const theme: ChartTheme = {
    color,
    alpha,
    hatch,
    dots,
    foreground: color('var(--foreground)'),
    muted: color('var(--muted-foreground)'),
    border: color('var(--border)'),
    background: color('var(--background)'),
    font,
    textWidth,
    motion: !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  };
  return theme;
}

/** The colours and motion a theme resolved to, to tell a real theme change. */
export function signature(t: ChartTheme): string {
  const tones = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => t.color(`var(--chart-${n})`));
  return [t.foreground, t.muted, t.border, t.background, t.motion, ...tones].join('|');
}

/** Escapes caller text for the tooltip's HTML. */
export function esc(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}

export interface TooltipRow {
  label: string;
  value: string;
  /** Swatch colour (resolved), drawn solid, or hatched when `hatched`. */
  swatch: string;
  hatched?: boolean;
  dashed?: boolean;
}

/**
 * The EvilCharts tooltip card, as HTML with token classes: label on top, a
 * row per series with its swatch, the caller's preformatted value right.
 */
export function tooltipHtml(title: string, rows: readonly TooltipRow[]): string {
  const items = rows
    .map((r) => {
      const sw = r.hatched
        ? `<span class="hatch size-2.5 shrink-0 rounded-[2px] border${r.dashed ? ' border-dashed' : ''}" style="color:${r.swatch};border-color:${r.swatch}"></span>`
        : `<span class="size-2.5 shrink-0 rounded-[2px]" style="background:${r.swatch}"></span>`;
      return `<div class="flex w-full items-center gap-2">${sw}<div class="flex flex-1 items-center justify-between gap-4 leading-none"><span class="text-muted-foreground">${esc(r.label)}</span><span class="font-mono font-medium text-foreground tabular-nums">${esc(r.value)}</span></div></div>`;
    })
    .join('');
  return `<div class="grid min-w-32 items-start gap-1.5 rounded-lg border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-xl"><div class="font-medium">${esc(title)}</div><div class="grid gap-1.5">${items}</div></div>`;
}

/** Tooltip shell: ECharts' own box is cleared; the card above draws it. */
export function tooltipBase(t: ChartTheme) {
  return {
    trigger: 'axis' as const,
    confine: true,
    // WCAG 1.4.13: the pointer can move onto the tooltip without it vanishing.
    enterable: true,
    backgroundColor: 'transparent',
    borderWidth: 0,
    padding: 0,
    extraCssText: 'box-shadow:none;border-radius:0;',
    transitionDuration: t.motion ? 0.2 : 0,
    textStyle: { fontFamily: t.font },
  };
}

/** Grid sized like the EvilCharts container: labels inside, a little air. */
export function gridBase(top = 8) {
  return {
    left: 0,
    right: 4,
    top,
    bottom: 0,
    outerBoundsMode: 'same' as const,
    outerBoundsContain: 'axisLabel' as const,
  };
}

/** The category (bottom) axis: no rule, no ticks, muted xs labels. */
export function categoryAxis(t: ChartTheme, labels: readonly string[]) {
  return {
    type: 'category' as const,
    data: [...labels],
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: {
      color: t.muted,
      fontSize: 12,
      fontFamily: t.font,
      margin: 10,
      hideOverlap: true,
    },
    axisPointer: { type: 'shadow' as const },
  };
}

/** The value (left) axis: dashed half-strength grid, compact ticks. */
export function valueAxis(t: ChartTheme, formatTick?: (v: number) => string) {
  return {
    type: 'value' as const,
    splitNumber: 4,
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: {
      color: t.muted,
      fontSize: 12,
      fontFamily: t.font,
      margin: 8,
      ...(formatTick ? { formatter: (v: number) => formatTick(v) } : {}),
    },
    splitLine: { lineStyle: { color: t.alpha(t.border, 0.5), type: [3, 3] as number[], width: 1 } },
  };
}

/** Subtle intro: bars grow left to right in 400 ms; none under reduced motion. */
export function motion(t: ChartTheme, count: number) {
  if (!t.motion) return { animation: false };
  const step = count > 1 ? Math.min(18, 240 / count) : 0;
  return {
    animation: true,
    animationDuration: 400,
    animationEasing: 'cubicOut' as const,
    animationDelay: (i: number) => i * step,
    animationDurationUpdate: 250,
    animationEasingUpdate: 'cubicOut' as const,
  };
}
