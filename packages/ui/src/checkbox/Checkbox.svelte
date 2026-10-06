<script lang="ts">
  import { Checkbox as CheckboxPrimitive } from 'bits-ui';
  import Check from '@lucide/svelte/icons/check';
  import Minus from '@lucide/svelte/icons/minus';
  import { cn } from '../utils';
  import { getFieldContext, mergeDescribedBy } from '../field/context';

  type Props = Omit<CheckboxPrimitive.RootProps, 'children' | 'child'>;

  let {
    checked = $bindable(false),
    indeterminate = $bindable(false),
    ref = $bindable(null),
    id,
    class: className,
    'aria-describedby': describedBy,
    'aria-invalid': ariaInvalid,
    required,
    disabled,
    ...rest
  }: Props = $props();

  const field = getFieldContext();
</script>

<!-- The box is 20 px; the ::after box extends the hit area to 44 px (FND-FR-89). -->
<CheckboxPrimitive.Root
  bind:checked
  bind:indeterminate
  bind:ref
  id={id ?? field?.controlId}
  aria-describedby={mergeDescribedBy(field, describedBy as string | undefined)}
  aria-invalid={ariaInvalid ?? (field?.invalid || undefined)}
  required={required ?? field?.required}
  disabled={disabled ?? field?.disabled}
  class={cn(
    'peer relative inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[0.3125rem]',
    'border border-input bg-card text-primary-foreground shadow-xs transition-colors',
    'after:absolute after:-inset-3',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
    'data-[state=checked]:border-primary data-[state=checked]:bg-primary',
    'data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary',
    'aria-invalid:border-destructive',
    'disabled:cursor-not-allowed disabled:opacity-50',
    className as string,
  )}
  {...rest}
>
  {#snippet children({ checked, indeterminate })}
    {#if indeterminate}
      <Minus class="size-3.5" strokeWidth={3} aria-hidden="true" />
    {:else if checked}
      <Check class="size-3.5" strokeWidth={3} aria-hidden="true" />
    {/if}
  {/snippet}
</CheckboxPrimitive.Root>
