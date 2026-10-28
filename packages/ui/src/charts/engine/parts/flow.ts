/**
 * Chart part `flow`: Flows and relations: sankey, graph (force / circular), chord, theme river
 * and its single axis.
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.flow]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { SankeyChart, GraphChart, ChordChart, ThemeRiverChart } from 'echarts/charts';
import { SingleAxisComponent } from 'echarts/components';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([
  SankeyChart,
  GraphChart,
  ChordChart,
  ThemeRiverChart,
  SingleAxisComponent,
]);
