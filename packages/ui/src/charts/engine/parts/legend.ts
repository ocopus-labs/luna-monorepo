/**
 * Chart part `legend`: The ECharts legend (plain and scroll). Most of our charts draw their legend
 * in markup instead; this is for the bespoke `EChart` option that needs one.
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.legend]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { LegendComponent } from 'echarts/components';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([LegendComponent]);
