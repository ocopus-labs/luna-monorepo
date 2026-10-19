<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Field, Input, Select } from '@ocopus/ui';
  import { EXPIRY_OPTIONS, customExpiryBounds, type ExpiryChoice } from './present';

  /**
   * The required expiry picker (D13): 30 days, 90 days (default), 1 year or
   * a date in the business's timezone up to a year out. There is no "never".
   */
  interface Props {
    choice: ExpiryChoice;
    custom: string;
    timeZone: string;
    maxDays: number;
    error?: string;
    label?: string;
  }

  let {
    choice = $bindable('90'),
    custom = $bindable(''),
    timeZone,
    maxDays,
    error = '',
    label,
  }: Props = $props();

  const bounds = $derived(customExpiryBounds(timeZone, maxDays));
</script>

<div class="grid gap-3 sm:grid-cols-2">
  <Field.Root required>
    <Field.Label>{label ?? m.settings_keys_expires()}</Field.Label>
    <Select
      options={EXPIRY_OPTIONS}
      value={choice}
      onValueChange={(v) => (choice = v as ExpiryChoice)}
    />
    <Field.Description>{m.settings_keys_expiry_hint()}</Field.Description>
  </Field.Root>
  {#if choice === 'custom'}
    <Field.Root invalid={!!error} required>
      <Field.Label>{m.settings_keys_last_day()}</Field.Label>
      <Input type="date" bind:value={custom} min={bounds.min} max={bounds.max} />
      <Field.Error message={error} />
    </Field.Root>
  {:else if error}
    <p class="self-end text-sm font-medium text-destructive" role="alert">{error}</p>
  {/if}
</div>
