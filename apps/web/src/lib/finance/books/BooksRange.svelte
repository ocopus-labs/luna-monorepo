<script lang="ts">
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
  import { PeriodStepper } from '@ocopus/ui';
  import { page } from '$app/state';
  import { setQuery } from '$lib/finance/expenses/url';
  import { presetLabel } from './labels';

  /**
   * The books period control (RX-30): `‹ October 2026 ›` with This month,
   * Last month, This financial year and Last financial year, or a custom
   * range up to a year. Dates are business-calendar keys in the URL
   * (`from`, `to`); the API reads them as books dates, so a month edge is
   * the business's own.
   */
  interface Props {
    from: string;
    to: string;
    today: string;
    fyStartMonth: number;
  }
  let { from, to, today, fyStartMonth }: Props = $props();

  const active = $derived(booksPresetOf({ from, to }, today, fyStartMonth));
  const label = $derived(
    active && (active === 'fy_to_date' || active === 'last_fy')
      ? presetLabel(active)
      : periodLabel({ from, to }, today),
  );
  const presets = $derived(BOOKS_PRESETS.map((id) => ({ id, label: presetLabel(id) })));

  function set(r: { from: string; to: string }) {
    setQuery(page.url, { from: r.from, to: r.to, cursor: null });
  }
  /** One period earlier or later, same shape (a month steps a month; finance `stepPeriod`). */
  function step(dir: -1 | 1) {
    const next = stepPeriod({ from, to, preset: classifyPeriod(from, to, today) }, dir, today);
    if (next) set(next);
  }
</script>

<PeriodStepper
  {label}
  {from}
  {to}
  max={today}
  {presets}
  activePreset={active}
  nextDisabled={to >= today}
  maxDays={BOOKS_RANGE_MAX_DAYS}
  onPrev={() => step(-1)}
  onNext={() => step(1)}
  onPreset={(id) => set(booksPresetRange(id as BooksPreset, today, fyStartMonth))}
  onCustom={(f, t) => set({ from: f, to: t })}
/>
