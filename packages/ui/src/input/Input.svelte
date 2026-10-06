<script lang="ts" module>
  import type { HTMLInputAttributes } from 'svelte/elements';

  export type InputProps = Omit<HTMLInputAttributes, 'type' | 'value'> & {
    type?: Exclude<HTMLInputAttributes['type'], 'checkbox' | 'radio' | 'file'>;
    value?: string | number | null;
    ref?: HTMLInputElement | null;
  };

  /** Shared look for text-like controls (Input, PasswordInput, later Textarea). */
  export const inputClass = [
    'flex h-11 w-full min-w-0 rounded-lg border border-input bg-card px-3 py-2',
    'text-base text-foreground shadow-xs transition-colors sm:text-sm',
    'placeholder:text-muted-foreground',
    'focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring/40',
    'disabled:cursor-not-allowed disabled:opacity-60',
    'aria-invalid:border-destructive aria-invalid:focus-visible:outline-destructive/40',
  ].join(' ');
</script>

<script lang="ts">
  import { cn } from '../utils';
  import { getFieldContext, mergeDescribedBy } from '../field/context';

  let {
    type = 'text',
    value = $bindable(),
    ref = $bindable(null),
    id,
    class: className,
    'aria-describedby': describedBy,
    'aria-invalid': ariaInvalid,
    required,
    disabled,
    ...rest
  }: InputProps = $props();

  const field = getFieldContext();
</script>

<input
  bind:this={ref}
  bind:value
  {type}
  id={id ?? field?.controlId}
  aria-describedby={mergeDescribedBy(field, describedBy)}
  aria-invalid={ariaInvalid ?? (field?.invalid || undefined)}
  required={required ?? (field?.required || undefined)}
  disabled={disabled ?? (field?.disabled || undefined)}
  class={cn(inputClass, className as string)}
  {...rest}
/>
