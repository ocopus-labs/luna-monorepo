/**
 * Chart part `heatmap`: The engine heatmap series and the visual map that colours it (the markup
 * `Heatmap` needs no engine).
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.heatmap]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { HeatmapChart } from 'echarts/charts';
import { VisualMapComponent } from 'echarts/components';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([HeatmapChart, VisualMapComponent]);
