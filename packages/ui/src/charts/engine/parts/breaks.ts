/**
 * Chart part `breaks`: axis breaks (a zigzag cut in the value axis), so a
 * waterfall whose steps are small beside its totals can scale to the steps
 * and still say the axis doesn't start at zero.
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.breaks]}`); Vite gives it
 * its own chunk, so only charts that cut their axis download it.
 */
import { AxisBreak } from 'echarts/features';
import { registerOnce } from './register-once';

/** Registers the axis-break feature with ECharts (idempotent). */
export const register = registerOnce([AxisBreak]);
