/**
 * Chart part `scatter`: Scatter and ripple-scatter series (bubble charts, outlet points on a map).
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.scatter]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { ScatterChart, EffectScatterChart } from 'echarts/charts';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([ScatterChart, EffectScatterChart]);
