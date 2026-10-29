/**
 * Chart part `geo`: Geography: the geo component, map series, lines (flows
 * between places) and scatter (callout dots, outlets, names at measured
 * px). GeoJSON is never bundled: the VIZ-6 maps fetch their asset
 * (`../../geo/assets.ts`) and hand its regions to `registerMap`.
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.geo]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { MapChart, LinesChart, ScatterChart } from 'echarts/charts';
import { GeoComponent } from 'echarts/components';
import { registerMap as engineRegisterMap } from '../runtime';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([MapChart, LinesChart, ScatterChart, GeoComponent]);

/** Gives ECharts a map's regions under `name` (a FeatureCollection). */
export function registerMap(name: string, geoJson: object): void {
  engineRegisterMap(name, geoJson as Parameters<typeof engineRegisterMap>[1]);
}
