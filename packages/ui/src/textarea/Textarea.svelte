<script lang="ts">
  import type { HTMLTextareaAttributes } from 'svelte/elements';
  import { cn } from '../utils';
  import { inputClass } from '../input/Input.svelte';
  import { getFieldContext, mergeDescribedBy } from '../field/context';

  /**
   * Multi-line text (PRD 00 §13.1). With `maxlength`, a live "n / max"
   * counter is shown under the field and read out only when it changes by
   * the user's hand (`aria-live="polite"`, after 80% of the limit).
   */
  type Props = Omit<HTMLTextareaAttributes, 'value'> & {
    value?: string | null;
    ref?: HTMLTextAreaElement | null;
    /** Show the character counter when `maxlength` is set (default true). */
    showCount?: boolean;
  };

  let {
    value = $bindable(''),
    ref = $bindable(null),
    id,
    rows = 3,
    maxlength,
    showCount = true,
    class: className,
    'aria-describedby': describedBy,
    'aria-invalid': ariaInvalid,
    required,
    disabled,
    ...rest
  }: Props = $props();

  const field = getFieldContext();
  const uid = $props.id();
  const countId = `${uid}-count`;
  const length = $derived((value ?? '').length);
  const limit = $derived(typeof maxlength === 'number' ? maxlength : null);
  const counted = $derived(showCount && limit !== null);
  const near = $derived(limit !== null && length >= limit * 0.8);
</script>

<div class="flex flex-col gap-1">
  <textarea
    bind:this={ref}
    bind:value
    id={id ?? field?.controlId}
    {rows}
    {maxlength}
    aria-describedby={mergeDescribedBy(
      field,
      [describedBy, counted ? countId : null].filter(Boolean).join(' ') || undefined,
    )}
    aria-invalid={ariaInvalid ?? (field?.invalid || undefined)}
    required={required ?? (field?.required || undefined)}
    disabled={disabled ?? (field?.disabled || undefined)}
    class={cn(inputClass, 'h-auto min-h-24 resize-y py-2.5 leading-6', className as string)}
    {...rest}></textarea>
  {#if counted}
    <p
      id={countId}
      class={cn(
        'self-end text-xs tabular-nums',
        near ? 'text-foreground' : 'text-muted-foreground',
      )}
      aria-live={near ? 'polite' : 'off'}
    >
      {length} / {limit}
    </p>
  {/if}
</div>
