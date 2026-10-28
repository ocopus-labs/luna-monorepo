/**
 * Chart part `markers`: Mark lines, points and areas: targets, averages, annotations.
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.markers]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { MarkLineComponent, MarkPointComponent, MarkAreaComponent } from 'echarts/components';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([MarkLineComponent, MarkPointComponent, MarkAreaComponent]);
