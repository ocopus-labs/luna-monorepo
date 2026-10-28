/**
 * Chart part `cartesian`: bar and line series on the cartesian grid, the
 * base of the cartesian family and what every chart that shipped before
 * VIZ-1 draws (BarChart, ComparisonBars, TrendChart). The rest of the family
 * is opt-in: `scatter`, `stats`, `heatmap`, `custom`, `markers`, `zoom`.
 *
 * Their code lives in the core chunk (see ../runtime.ts for the measured
 * reason); this part is what registers them, so the core itself draws no
 * series.
 */
import { BarChart, LineChart } from '../runtime';
import { registerOnce } from './register-once';

/** Registers the bar and line series with ECharts (idempotent). */
export const register = registerOnce([BarChart, LineChart]);
