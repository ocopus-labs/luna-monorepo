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
