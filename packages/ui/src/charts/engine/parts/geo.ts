/**
 * Chart part `geo`: Geography: the geo component, map series and lines (flows between
 * places). GeoJSON is never bundled: callers fetch it and `registerMap` it.
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.geo]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { MapChart, LinesChart } from 'echarts/charts';
import { GeoComponent } from 'echarts/components';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([MapChart, LinesChart, GeoComponent]);
