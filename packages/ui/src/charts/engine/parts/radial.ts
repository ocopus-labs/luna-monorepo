/**
 * Chart part `radial`: Part-of-whole and radial series: pie / donut / rose, gauge, funnel, radar
 * and the polar coordinate system (radial bars), with label layout so slice
 * labels don't overlap.
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.radial]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { PieChart, GaugeChart, FunnelChart, RadarChart } from 'echarts/charts';
import { PolarComponent, RadarComponent } from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([
  PieChart,
  GaugeChart,
  FunnelChart,
  RadarChart,
  PolarComponent,
  RadarComponent,
  LabelLayout,
]);
