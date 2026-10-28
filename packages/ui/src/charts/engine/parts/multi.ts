/**
 * Chart part `multi`: Multivariate: parallel coordinates.
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.multi]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { ParallelChart } from 'echarts/charts';
import { ParallelComponent } from 'echarts/components';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([ParallelChart, ParallelComponent]);
