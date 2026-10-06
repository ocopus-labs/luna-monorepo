<script lang="ts">
  import type { HTMLInputAttributes } from 'svelte/elements';
  import { cn } from '../utils';
  import { inputClass } from '../input/Input.svelte';
  import { getFieldContext, mergeDescribedBy } from '../field/context';

  /**
   * A wall-clock time, `HH:mm` in 24 h (PRD 00 §13.1 TimeInput). Built on the
   * native time control so every platform gives its own accessible picker
   * and keyboard entry; the value is always the 24 h `HH:mm` string whatever
   * the device shows. Times are business-local: no zone is attached here.
   */
  type Props = Omit<HTMLInputAttributes, 'type' | 'value'> & {
    value?: string;
    ref?: HTMLInputElement | null;
  };

  let {
    value = $bindable(''),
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

<input
  bind:this={ref}
  bind:value
  type="time"
  step="60"
  id={id ?? field?.controlId}
  aria-describedby={mergeDescribedBy(field, describedBy)}
  aria-invalid={ariaInvalid ?? (field?.invalid || undefined)}
  required={required ?? (field?.required || undefined)}
  disabled={disabled ?? (field?.disabled || undefined)}
  class={cn(inputClass, 'w-32 tabular-nums', className as string)}
  {...rest}
/>
