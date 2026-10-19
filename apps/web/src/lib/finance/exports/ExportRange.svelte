<script lang="ts">
  import {
    FILING_PRESETS,
    classifyFiling,
    filingPeriod,
    spanDays,
    type FilingPreset,
  } from '@ocopus/client-core';
  import { FINANCE_RANGE_MAX_DAYS } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Field, Input, Select } from '@ocopus/ui';
  import { rangeLabel } from '../gst/format';
  import { filingPresetLabel } from './labels';

  /**
   * The date range of one export (finance-brief §5.5): filing presets (last
   * month, this and last quarter, this financial year) or two custom dates,
   * `from ≤ to`, at most 366 days, never past today. All business-timezone
   * date keys; the server resolves them the same way. A preset select, not
   * the ‹ › PeriodStepper: an export is a form you fill in once, and its
   * presets are filing periods (quarters, the financial year).
   */
  interface Props {
    /** Field name prefix, unique per section. */
    id: string;
    from: string;
    to: string;
    today: string;
    fyStartMonth: number;
    presets?: readonly FilingPreset[];
    onchange: (from: string, to: string) => void;
  }
  let {
    id,
    from,
    to,
    today,
    fyStartMonth,
    presets = FILING_PRESETS.map((p) => p.id),
    onchange,
  }: Props = $props();

  const preset = $derived(classifyFiling(from, to, today, fyStartMonth));
  let custom = $state(false);
  const choice = $derived(custom || !preset ? 'custom' : preset);
  const options = $derived([
    ...FILING_PRESETS.filter((p) => presets.includes(p.id)).map((p) => ({
      value: p.id,
      label: filingPresetLabel(p.id),
    })),
    { value: 'custom', label: m.finance_export_custom_dates() },
  ]);

  let draftFrom = $state('');
  let draftTo = $state('');
  $effect(() => {
    draftFrom = from;
    draftTo = to;
  });

  const error = $derived.by(() => {
    if (choice !== 'custom') return null;
    if (!draftFrom || !draftTo) return m.finance_export_pick_both();
    if (draftFrom > draftTo) return m.finance_export_start_after_end();
    if (draftTo > today) return m.finance_export_end_future();
    if (spanDays(draftFrom, draftTo) > FINANCE_RANGE_MAX_DAYS)
      return m.finance_export_max_days({ days: FINANCE_RANGE_MAX_DAYS });
    return null;
  });

  function pick(value: string) {
    if (value === 'custom') {
      custom = true;
      return;
    }
    custom = false;
    const r = filingPeriod(value as FilingPreset, today, fyStartMonth);
    onchange(r.from, r.to);
  }

  function commit() {
    if (!error) onchange(draftFrom, draftTo);
  }
</script>

<div class="flex flex-col gap-3">
  <Field.Root>
    <Field.Label>{m.finance_export_period()}</Field.Label>
    <Select value={choice} {options} onValueChange={pick} class="w-full sm:w-64" />
    {#if choice !== 'custom'}
      <Field.Description>{rangeLabel(from, to)}</Field.Description>
    {/if}
  </Field.Root>
  {#if choice === 'custom'}
    <div class="grid grid-cols-2 gap-3 sm:max-w-md">
      <Field.Root invalid={!!error}>
        <Field.Label>{m.finance_export_from()}</Field.Label>
        <Input
          type="date"
          name="{id}-from"
          bind:value={draftFrom}
          max={today}
          aria-describedby="{id}-range-msg"
          onchange={commit}
        />
      </Field.Root>
      <Field.Root invalid={!!error}>
        <Field.Label>{m.finance_export_to()}</Field.Label>
        <Input
          type="date"
          name="{id}-to"
          bind:value={draftTo}
          max={today}
          aria-describedby="{id}-range-msg"
          onchange={commit}
        />
      </Field.Root>
    </div>
    <p
      id="{id}-range-msg"
      class="text-[0.8125rem] {error ? 'text-destructive' : 'text-muted-foreground'}"
      aria-live="polite"
    >
      {error ?? rangeLabel(draftFrom, draftTo)}
    </p>
  {/if}
</div>
