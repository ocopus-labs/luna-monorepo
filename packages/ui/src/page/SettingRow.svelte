<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Field } from '../field';
  import { cn } from '../utils';

  /**
   * One setting (UI-1 draft): its label and what it does on the left, the
   * control on the right (`inline`: a switch, a select, a short number), or
   * the control under the words (`stacked`: a wide input). The control gets
   * its id and `aria-describedby` from the row's `Field`. `indent` marks a
   * setting that only applies while the one above it is on; `disabled`
   * greys it out when that switch is off, instead of leaving it editable.
   * Rows are at least 48 px, so a 40 px control has room on a tablet.
   */
  interface Props {
    label: string;
    description?: string;
    layout?: 'inline' | 'stacked';
    indent?: boolean;
    disabled?: boolean;
    invalid?: boolean;
    error?: string | null;
    control: Snippet;
    class?: string;
  }

  let {
    label,
    description,
    layout = 'inline',
    indent = false,
    disabled = false,
    invalid = false,
    error = null,
    control,
    class: className,
  }: Props = $props();
</script>

<Field.Root
  {disabled}
  invalid={invalid || !!error}
  data-slot="setting-row"
  class={cn(
    'min-h-12 py-4 first:pt-0 last:pb-0',
    layout === 'inline'
      ? 'grid! grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1'
      : 'flex-col',
    indent && 'ml-1 border-l-2 border-l-border pl-4',
    disabled && 'opacity-60',
    className,
  )}
>
  <div class="flex min-w-0 flex-col gap-1">
    <Field.Label class="text-sm font-medium text-foreground">{label}</Field.Label>
    {#if description}
      <Field.Description class="text-[0.8125rem] leading-5 text-pretty">
        {description}
      </Field.Description>
    {/if}
  </div>
  <div class={cn(layout === 'inline' ? 'justify-self-end' : 'mt-2 w-full max-w-md')}>
    {@render control()}
  </div>
  {#if error}<Field.Error class={layout === 'inline' ? 'col-span-2' : ''}>{error}</Field.Error>{/if}
</Field.Root>
