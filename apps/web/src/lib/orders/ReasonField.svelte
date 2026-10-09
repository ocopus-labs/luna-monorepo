<script lang="ts">
  import { Button, Field, Textarea, cn } from '@ocopus/ui';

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
  let {
    value = $bindable(''),
    label = 'Reason (optional)',
    chips,
    max,
    disabled = false,
  }: Props = $props();
</script>

<Field.Root>
  <Field.Label>{label}</Field.Label>
  <div class="flex flex-wrap gap-1.5" role="group" aria-label="Common reasons">
    {#each chips as chip (chip)}
      {@const on = value.trim() === chip}
      <Button
        variant="outline"
        size="sm"
        aria-pressed={on}
        {disabled}
        class={cn('rounded-full', on && 'border-primary/50 bg-accent text-accent-foreground')}
        onclick={() => (value = on ? '' : chip)}>{chip}</Button
      >
    {/each}
  </div>
  <Textarea bind:value maxlength={max} rows={2} {disabled} placeholder="Or write your own" />
</Field.Root>
