import type { RetailGrouping, RetailReportId } from '@ocopus/client-core';
import { formattingLocale } from '@ocopus/i18n';
import { m } from '@ocopus/i18n/messages';

/**
 * RX-46 Reports › Retail: titles, groupings, presets and number words for
 * the retail report pages. Display only: every figure comes from the API.
 */

/** Groupings a report offers; the first is its default. */
export const REPORT_GROUPINGS: Readonly<Record<RetailReportId, readonly RetailGrouping[]>> = {
  'sell-through': ['style', 'category', 'variant'],
  'size-curve': [],
  ageing: ['category', 'style', 'variant'],
  abc: ['style', 'variant', 'category'],
  valuation: ['category', 'style', 'variant'],
  gmroi: ['category', 'style'],
};

/** Reports over a date range (the rest are stock as of now). */
export function usesPeriod(report: RetailReportId): boolean {
  return report !== 'ageing' && report !== 'valuation';
}

export function reportTitle(report: RetailReportId): string {
  switch (report) {
    case 'sell-through':
      return m.dash_rr_sell_through();
    case 'size-curve':
      return m.dash_rr_size_curve();
    case 'ageing':
      return m.dash_rr_ageing();
    case 'abc':
      return m.dash_rr_abc();
    case 'valuation':
      return m.dash_rr_valuation();
    case 'gmroi':
      return m.dash_rr_gmroi();
  }
}

/** One line for the Reports hub row. */
export function reportDesc(report: RetailReportId): string {
  switch (report) {
    case 'sell-through':
      return m.dash_rr_sell_through_desc();
    case 'size-curve':
      return m.dash_rr_size_curve_desc();
    case 'ageing':
      return m.dash_rr_ageing_desc();
    case 'abc':
      return m.dash_rr_abc_desc();
    case 'valuation':
      return m.dash_rr_valuation_desc();
    case 'gmroi':
      return m.dash_rr_gmroi_desc();
  }
}

/** The definition under the page title. */
export function reportLead(report: RetailReportId): string {
  switch (report) {
    case 'sell-through':
      return m.dash_rr_lead_sell_through();
    case 'size-curve':
      return m.dash_rr_lead_size_curve();
    case 'ageing':
      return m.dash_rr_lead_ageing();
    case 'abc':
      return m.dash_rr_lead_abc();
    case 'valuation':
      return m.dash_rr_lead_valuation();
    case 'gmroi':
      return m.dash_rr_lead_gmroi();
  }
}

export function groupingLabel(by: RetailGrouping): string {
  return by === 'category'
    ? m.dash_rr_by_category()
    : by === 'style'
      ? m.dash_rr_by_style()
      : m.dash_rr_by_variant();
}

/** ABC class splits offered (A / B / C cumulative %). */
export const ABC_PRESETS = [
  { id: '80-15', a: '80', b: '15', label: '80 / 15 / 5' },
  { id: '70-20', a: '70', b: '20', label: '70 / 20 / 10' },
  { id: '50-30', a: '50', b: '30', label: '50 / 30 / 20' },
] as const;

/** Age bucket edges offered, in days. */
export const AGE_PRESETS = [
  { edges: '30,60,90,180,365', label: '30 · 60 · 90 · 180 · 365' },
  { edges: '15,30,60,90', label: '15 · 30 · 60 · 90' },
  { edges: '90,180,270,365', label: '90 · 180 · 270 · 365' },
] as const;

/** A server ratio (0.1234) as `12.3%`; `—` when there is none. */
export function pct(ratio: number | null | undefined): string {
  return ratio === null || ratio === undefined
    ? '—'
    : new Intl.NumberFormat(formattingLocale(), {
        style: 'percent',
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }).format(ratio);
}

/** Percentage points with a sign: `+10.7` / `−3.9`; `—` when there are none. */
export function pts(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  if (value === 0) return '0.0';
  const s = Math.abs(value).toFixed(1);
  return value > 0 ? `+${s}` : `−${s}`;
}
