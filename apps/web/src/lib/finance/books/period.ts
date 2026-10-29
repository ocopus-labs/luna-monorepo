import {
  BOOKS_PRESETS,
  BOOKS_RANGE_MAX_DAYS,
  booksPresetOf,
  booksPresetRange,
  classifyPeriod,
  periodLabel,
  stepPeriod,
  type BooksPreset,
} from '@ocopus/client-core';
import { setQuery } from '$lib/finance/expenses/url';
import { presetLabel } from './labels';

/**
 * The books period (RX-30, UI-4c): the props for the shared `PeriodStepper`
 * (`‹ October 2026 ›` with This month, Last month, This financial year, Last
 * financial year, or a custom range up to a year). Dates are
 * business-calendar keys in the URL (`from`, `to`), read by the API as
 * books dates. Replaces the old `BooksRange` wrapper; used by Books and HQ
 * › Profit and loss.
 *
 * `url` is read when a control is pressed, so pass a getter.
 */
export function booksPeriod(
  url: () => URL,
  r: { from: string; to: string },
  today: string,
  fyStartMonth: number,
) {
  const set = (next: { from: string; to: string }) =>
    setQuery(url(), { from: next.from, to: next.to, cursor: null });
  const active = booksPresetOf(r, today, fyStartMonth);
  return {
    label:
      active && (active === 'fy_to_date' || active === 'last_fy')
        ? presetLabel(active)
        : periodLabel(r, today),
    from: r.from,
    to: r.to,
    max: today,
    presets: BOOKS_PRESETS.map((id) => ({ id, label: presetLabel(id) })),
    activePreset: active,
    nextDisabled: r.to >= today,
    maxDays: BOOKS_RANGE_MAX_DAYS,
    onPrev: () => {
      const next = stepPeriod({ ...r, preset: classifyPeriod(r.from, r.to, today) }, -1, today);
      if (next) set(next);
    },
    onNext: () => {
      const next = stepPeriod({ ...r, preset: classifyPeriod(r.from, r.to, today) }, 1, today);
      if (next) set(next);
    },
    onPreset: (id: string) => set(booksPresetRange(id as BooksPreset, today, fyStartMonth)),
    onCustom: (from: string, to: string) => set({ from, to }),
  };
}
