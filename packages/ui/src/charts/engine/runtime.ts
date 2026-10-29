/**
 * The ECharts core every chart needs (charts-plan §3). `initChart` registers
 * the canvas renderer, the cartesian grid, the tooltip with its axis pointer,
 * and aria (decal patterns for colour-blind mode, off unless an option
 * enables it), and no series: every series family is a lazily loaded part
 * (`./chart-parts.ts`, `./parts/*`) that the chart names and registers.
 * `EChart.svelte` imports this module dynamically, so the engine is its own
 * chunk and only routes that mount a chart download it.
 *
 * The bar and line *code* ships in this chunk although only the `cartesian`
 * part registers it (it imports them from here). Nearly every chart page
 * draws bars or lines, and as their own chunk they cost more: measured in the
 * VIZ-1 web build, a bar/line page loaded ~8 KB gz more in 3 files with the
 * bar/line helpers split out, and ~14 KB more in ~20 files when Vite cut them
 * into small chunks shared with the other families.
 */
import { init, registerMap, use, type EChartsType } from 'echarts/core';
import {
  AriaComponent,
  AxisPointerComponent,
  GridComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { BarChart, LineChart } from 'echarts/charts';

/**
 * For the parts: `use` (see `./parts/register-once.ts` for why it comes
 * through here), the bar and line series (`./parts/cartesian.ts`) and
 * `registerMap` (the `geo` part hands ECharts a map's regions).
 */
export { use, registerMap, BarChart, LineChart };

const CORE = [GridComponent, TooltipComponent, AxisPointerComponent, AriaComponent, CanvasRenderer];

let registered = false;

/**
 * `init` with the core registered. Registration runs inside the call, not
 * at module top level: `@ocopus/ui` is marked side-effect free, so a bare
 * top-level `use()` beside a re-export would be tree-shaken away. The
 * caller registers its parts before calling this (`loadEngine`).
 */
export function initChart(host: HTMLElement): EChartsType {
  if (!registered) {
    use(CORE);
    registered = true;
  }
  return init(host, null, { renderer: 'canvas' });
}
