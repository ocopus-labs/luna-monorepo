/**
 * Measures axis-label text in the chart font (12 px, the axis label size)
 * on the theme's 1×1 canvas, so option builders can fit category labels to
 * the room they have (VIZ-2, `options/labels.ts`). Without a 2D context
 * (jsdom) it estimates from the character count.
 */
export interface TextProbe {
  ctx: CanvasRenderingContext2D | null;
  font: string;
}

/** `ChartTheme.textWidth` for a probe. */
export function textMeasure(probe: TextProbe): (text: string) => number {
  const { ctx } = probe;
  if (!ctx) return (text) => text.length * 6.6;
  ctx.font = `12px ${probe.font}`;
  return (text) => ctx.measureText(text).width;
}

let shared: ((text: string) => number) | null = null;

/**
 * The same measure for a component that lays its chart out before the
 * engine loads (VIZ-5 grids grow their box to fit): a 2D context of its own
 * in the page's font, created once. Without a DOM or a 2D context (SSR,
 * jsdom) it estimates from the character count, as the theme does.
 */
export function pageTextWidth(): (text: string) => number {
  if (shared) return shared;
  let ctx: CanvasRenderingContext2D | null = null;
  let font = 'sans-serif';
  try {
    if (typeof document !== 'undefined') {
      ctx = document.createElement('canvas').getContext('2d');
      font = getComputedStyle(document.body).fontFamily || font;
    }
  } catch {
    ctx = null;
  }
  const measure = textMeasure({ ctx, font });
  if (ctx) shared = measure;
  return measure;
}
