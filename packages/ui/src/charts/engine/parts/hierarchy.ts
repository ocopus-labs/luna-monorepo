/**
 * Chart part `hierarchy`: Hierarchies: treemap, sunburst and tree.
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.hierarchy]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { TreemapChart, SunburstChart, TreeChart } from 'echarts/charts';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([TreemapChart, SunburstChart, TreeChart]);
