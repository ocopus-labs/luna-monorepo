/**
 * The ECharts runtime, tree-shaken to what our charts draw: bars, lines with
 * areas, a cartesian grid and the axis tooltip, on the canvas renderer.
 * `EChart.svelte` imports this module dynamically, so the engine is its own
 * chunk and only routes that mount a chart download it.
 */
import { init, use, type EChartsType } from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

let registered = false;

/**
 * `init` with our parts registered. Registration runs inside the call, not
 * at module top level: `@ocopus/ui` is marked side-effect free, so a bare
 * top-level `use()` beside a re-export would be tree-shaken away.
 */
export function initChart(host: HTMLElement): EChartsType {
  if (!registered) {
    use([BarChart, LineChart, GridComponent, TooltipComponent, CanvasRenderer]);
    registered = true;
  }
  return init(host, null, { renderer: 'canvas' });
}
