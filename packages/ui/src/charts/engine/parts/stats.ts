/**
 * Chart part `stats`: Statistical cartesian series: box plots, candlesticks and pictorial bars.
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.stats]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { BoxplotChart, CandlestickChart, PictorialBarChart } from 'echarts/charts';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([BoxplotChart, CandlestickChart, PictorialBarChart]);
