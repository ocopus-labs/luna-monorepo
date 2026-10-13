<script lang="ts">
  import { Switch as SwitchPrimitive } from 'bits-ui';
  import { cn } from '../utils';
  import { getFieldContext, mergeDescribedBy } from '../field/context';

  /**
   * An on/off setting that applies as a whole (PRD 00 §13.1 Switch). Use a
   * Checkbox for consent and agreements, a Switch for settings. The track is
   * 40 × 24; the hit area extends to 44 px. Inside `Field.Root
   * orientation="horizontal"` the label beside it names it.
   */
  type Props = Omit<SwitchPrimitive.RootProps, 'children' | 'child'>;

  let {
    checked = $bindable(false),
    ref = $bindable(null),
    id,
    class: className,
    'aria-describedby': describedBy,
    required,
    disabled,
    ...rest
  }: Props = $props();

  const field = getFieldContext();
</script>

<SwitchPrimitive.Root
  bind:checked
  bind:ref
  id={id ?? field?.controlId}
  aria-describedby={mergeDescribedBy(field, describedBy as string | undefined)}
  required={required ?? field?.required}
  disabled={disabled ?? field?.disabled}
  class={cn(
    'peer relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent',
    'transition-colors duration-150 after:absolute after:-inset-2.5',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
    'data-[state=checked]:bg-primary-ink data-[state=unchecked]:bg-input',
    'disabled:cursor-not-allowed disabled:opacity-50',
    className as string,
  )}
  {...rest}
>
  <SwitchPrimitive.Thumb
    class={cn(
      'pointer-events-none block size-5 rounded-full bg-card shadow-sm ring-0 transition-transform duration-150',
      'data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0',
    )}
  />
</SwitchPrimitive.Root>
