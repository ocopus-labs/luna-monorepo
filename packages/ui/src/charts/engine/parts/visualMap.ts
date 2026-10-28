/**
 * Chart part `visualMap`: The visual map alone (continuous and piecewise), for a choropleth or a
 * scatter coloured by value.
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.visualMap]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { VisualMapComponent } from 'echarts/components';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([VisualMapComponent]);
