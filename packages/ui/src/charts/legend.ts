/** Legend helpers the catalog components share (no runtime). */
import { m } from '@ocopus/i18n/messages';
import type { ChartLegendItem } from './ChartFrame.svelte';

/** A hatched "Forecast" entry when any row is a projection. */
export function forecastLegend(data: readonly { forecast?: boolean }[]): ChartLegendItem[] {
  if (!data.some((d) => d.forecast)) return [];
  return [
    {
      key: '__forecast',
      label: m.ui_chart_forecast_legend(),
      colour: 'var(--muted-foreground)',
      mark: 'hatched',
    },
  ];
}
