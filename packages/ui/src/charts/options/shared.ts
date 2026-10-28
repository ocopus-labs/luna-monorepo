/** Small pieces the option builders share. Pure data, no runtime. */
import type { ChartTheme } from '../engine/theme';

/** The hovered category of an axis-trigger tooltip (`-1` when none). */
export function axisIndex(items: unknown): number {
  return (items as { dataIndex: number }[])[0]?.dataIndex ?? -1;
}

/** The muted band behind the hovered category of a bar chart. */
export function shadowPointer(t: ChartTheme) {
  return { type: 'shadow', z: 0, shadowStyle: { color: t.alpha(t.muted, 0.12) } };
}
