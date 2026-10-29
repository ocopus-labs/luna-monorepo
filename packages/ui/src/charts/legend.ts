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

/** The visible line naming what a chart left out (no figure, or below zero), or null. */
export function leftOutNote(items: readonly { label: string }[]): string | null {
  if (!items.length) return null;
  return m.ui_chart_left_out({ names: items.map((d) => d.label).join(', ') });
}
