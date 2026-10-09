<script lang="ts">
  import { Field, Input, Select } from '@ocopus/ui';

  /**
   * A quantity with its unit beside it ("[9.855] [kg ▾]"): two labelled
   * fields on one row, the number first. Units are the item's family and its
   * own units (`entryUnitsFor`).
   */
  interface Props {
    label: string;
    qty: string;
    unit: string;
    units: readonly { value: string; label: string }[];
    description?: string;
    error?: string | null;
    required?: boolean;
    touch?: boolean;
    unitLabel?: string;
  }
  let {
    label,
    qty = $bindable(''),
    unit = $bindable(''),
    units,
    description,
    error = null,
    required = false,
    touch = false,
    unitLabel = 'Unit',
  }: Props = $props();
</script>

<div class="grid grid-cols-[minmax(0,1fr)_7rem] items-start gap-x-2">
  <Field.Root invalid={!!error} {required}>
    <Field.Label>{label}</Field.Label>
    <Input
      bind:value={qty}
      inputmode="decimal"
      autocomplete="off"
      class={touch ? 'h-12 text-lg tabular-nums' : 'tabular-nums'}
    />
    {#if description}<Field.Description>{description}</Field.Description>{/if}
    <Field.Error message={error ?? undefined} />
  </Field.Root>
  <Field.Root>
    <Field.Label>{unitLabel}</Field.Label>
    <Select bind:value={unit} options={units} class={touch ? 'h-12' : ''} />
  </Field.Root>
</div>
