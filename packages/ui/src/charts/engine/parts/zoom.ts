/**
 * Chart part `zoom`: Zooming and selecting: data zoom (inside and slider) and the brush.
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.zoom]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { DataZoomComponent, BrushComponent } from 'echarts/components';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([DataZoomComponent, BrushComponent]);
