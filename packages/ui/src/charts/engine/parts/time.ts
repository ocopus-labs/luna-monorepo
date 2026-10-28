/**
 * Chart part `time`: Time layouts: the calendar, the matrix and the timeline (playback).
 *
 * Loaded lazily by `EChart` (`parts={[chartParts.time]}`)); Vite gives it
 * its own chunk, so only pages drawing these types download it.
 */
import { CalendarComponent, MatrixComponent, TimelineComponent } from 'echarts/components';
import { registerOnce } from './register-once';

/** Registers the part's series and components with ECharts (idempotent). */
export const register = registerOnce([CalendarComponent, MatrixComponent, TimelineComponent]);
