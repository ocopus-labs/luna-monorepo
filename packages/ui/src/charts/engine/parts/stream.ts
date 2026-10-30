/**
 * Chart part `stream`: Theme river and its single axis (`StreamChart`).
 *
 * VIZ-7 split the VIZ-4 `flow` part (all four flow types, 30.5 KB gz) into
 * one part per type, so a page with only a sankey doesn't download the
 * graph, chord and theme river code. Loaded lazily by `EChart`
 * (`parts={[chartParts.stream]}`); Vite gives it its own chunk.
 */
import { ThemeRiverChart } from 'echarts/charts';
import { SingleAxisComponent } from 'echarts/components';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([ThemeRiverChart, SingleAxisComponent]);
