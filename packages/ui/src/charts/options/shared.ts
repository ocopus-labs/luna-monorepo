/** Small pieces the option builders share. Pure data, no runtime. */
import type { ChartSize, ChartTheme } from '../engine/theme';

/** The hovered category of an axis-trigger tooltip (`-1` when none). */
export function axisIndex(items: unknown): number {
  return (items as { dataIndex: number }[])[0]?.dataIndex ?? -1;
}

/** The muted band behind the hovered category of a bar chart. */
export function shadowPointer(t: ChartTheme) {
  return { type: 'shadow', z: 0, shadowStyle: { color: t.alpha(t.muted, 0.12) } };
}

/** The box has been measured (a size-aware option draws nothing before). */
export function hasRoom(size: ChartSize): boolean {
  return size.width > 0 && size.height > 0;
}

/** A 400 ms grow-in, or none under reduced motion; the theme's font for every text. */
export function introMotion(t: ChartTheme) {
  const base = { textStyle: { fontFamily: t.font } };
  if (!t.motion) return { ...base, animation: false };
  return { ...base, animationDuration: 400, animationEasing: 'cubicOut' as const };
}
