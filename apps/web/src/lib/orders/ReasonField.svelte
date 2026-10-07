<script lang="ts">
  import { Field, OptionGroup, Textarea } from '@ocopus/ui';

  /**
   * An optional reason with quick chips (orders-kds-brief §6, §8.2): a chip
   * fills the text, which stays editable; nothing is forced.
   */
  interface Props {
    value: string;
    label?: string;
    chips: readonly string[];
    max: number;
    disabled?: boolean;
  }
  let { value = $bindable(''), label = 'Reason (optional)', chips, max, disabled = false }: Props = $props();
  const chosen = $derived(chips.includes(value.trim()) ? value.trim() : '');
</script>

<div class="flex flex-col gap-3">
  <OptionGroup
    mode="single"
    aria-label="Common reasons"
    options={chips.map((c) => ({ value: c, label: c }))}
    value={chosen}
    onChange={(v) => (value = v)}
  />
  <Field.Root>
    <Field.Label>{label}</Field.Label>
    <Textarea bind:value maxlength={max} rows={2} {disabled} placeholder="Add a note" />
  </Field.Root>
</div>
