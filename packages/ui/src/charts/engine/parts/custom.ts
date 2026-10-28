/**
 * Chart part `custom`: The custom series: waffles, Gantt bars, anything drawn from our own shapes.
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.custom]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { CustomChart } from 'echarts/charts';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([CustomChart]);
