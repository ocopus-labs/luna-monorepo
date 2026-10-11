<script lang="ts">
  import { Button, Field, Input, Select } from '@ocopus/ui';
  import { istDay } from '../months';
  import { presetOf, presetRange, RANGE_PRESETS, type RangePreset } from './date-range';
  import type { AdminList } from './list-state.svelte';

  /**
   * The date filter of an admin list: Any time / Today / 7 days / 30 days /
   * This month / Custom, all IST calendar days (`from`/`to` in the URL, both
   * inclusive). Custom shows two date fields and an Apply.
   */
  interface Props {
    list: AdminList;
    /** What the dates filter, e.g. "Created", "Issued", "Received". */
    label: string;
  }

  let { list, label }: Props = $props();

  const today = istDay();
  const view = $derived(list.view);
  const preset = $derived(presetOf(view.from, view.to));

  let editing = $state(false);
  let customFrom = $state('');
  let customTo = $state('');
  $effect(() => {
    if (!editing) {
      customFrom = view.from ?? '';
      customTo = view.to ?? '';
    }
  });
  const showCustom = $derived(editing || preset === 'custom');
  const customError = $derived.by(() => {
    if (!customFrom && !customTo) return 'Choose a start or an end date.';
    if (customFrom && customTo && customFrom > customTo)
      return 'The start must be on or before the end.';
    return null;
  });

  function choose(value: string) {
    const p = value as RangePreset;
    if (p === 'custom') {
      editing = true;
      return;
    }
    editing = false;
    const r = presetRange(p);
    list.set({ from: r?.from ?? null, to: r?.to ?? null });
  }

  function apply() {
    if (customError) return;
    editing = false;
    list.set({ from: customFrom || null, to: customTo || null });
  }
</script>

<Field.Root class="w-40">
  <Field.Label>{label}</Field.Label>
  <Select options={RANGE_PRESETS} value={editing ? 'custom' : preset} onValueChange={choose} />
</Field.Root>
{#if showCustom}
  <Field.Root class="w-40">
    <Field.Label>From</Field.Label>
    <Input
      type="date"
      max={today}
      value={customFrom}
      oninput={(e) => {
        editing = true;
        customFrom = (e.currentTarget as HTMLInputElement).value;
      }}
    />
  </Field.Root>
  <Field.Root class="w-40" invalid={editing && !!customError}>
    <Field.Label>To</Field.Label>
    <Input
      type="date"
      max={today}
      value={customTo}
      oninput={(e) => {
        editing = true;
        customTo = (e.currentTarget as HTMLInputElement).value;
      }}
    />
    {#if editing && customError}<Field.Error>{customError}</Field.Error>{/if}
  </Field.Root>
  {#if editing}
    <Button variant="outline" onclick={apply} disabled={!!customError}>Apply</Button>
  {/if}
{/if}
