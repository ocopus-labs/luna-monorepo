<script lang="ts" module>
  import type { Snippet } from 'svelte';

  export interface RadioOption {
    value: string;
    label: string;
    description?: string;
    disabled?: boolean;
    /** The label's own language when it differs from the page (`मराठी` in a language picker). */
    lang?: string;
  }
</script>

<script lang="ts">
  import { RadioGroup as RadioGroupPrimitive } from 'bits-ui';
  import { cn } from '../utils';
  import { getFieldContext, mergeDescribedBy } from '../field/context';

  /**
   * Mutually exclusive choices (PRD 00 §13.1 RadioGroup; design-refs R13
   * radio cards). `variant="card"` makes each option a full-width card whose
   * whole surface is the hit target, with a title, a one-line description
   * and an optional trailing slot (e.g. a "Requires PRO" badge). Arrow keys
   * move between options. Inside a `Field.Root` the group is named by the
   * field's label.
   */
  interface Props {
    value?: string;
    options: readonly RadioOption[];
    variant?: 'list' | 'card';
    /** Lay cards out in columns from `sm` up. */
    columns?: 1 | 2;
    name?: string;
    disabled?: boolean;
    required?: boolean;
    onValueChange?: (value: string) => void;
    'aria-label'?: string;
    'aria-labelledby'?: string;
    'aria-describedby'?: string;
    /** Extra content at the end of an option (badges, hints). */
    trailing?: Snippet<[RadioOption]>;
    class?: string;
  }

  let {
    value = $bindable(''),
    options,
    variant = 'list',
    columns = 1,
    name,
    disabled,
    required,
    onValueChange,
    'aria-label': ariaLabel,
    'aria-labelledby': labelledBy,
    'aria-describedby': describedBy,
    trailing,
    class: className,
  }: Props = $props();

  const field = getFieldContext();
  const invalid = $derived(field?.invalid ?? false);
</script>

<RadioGroupPrimitive.Root
  bind:value
  {name}
  {onValueChange}
  id={field?.controlId}
  disabled={disabled ?? field?.disabled}
  required={required ?? field?.required}
  aria-label={ariaLabel}
  aria-labelledby={ariaLabel ? undefined : (labelledBy ?? field?.labelId)}
  aria-describedby={mergeDescribedBy(field, describedBy)}
  aria-invalid={invalid || undefined}
  class={cn(
    variant === 'card'
      ? cn('grid gap-3', columns === 2 && 'sm:grid-cols-2')
      : 'flex flex-col gap-1',
    className,
  )}
>
  {#each options as option (option.value)}
    <RadioGroupPrimitive.Item
      value={option.value}
      disabled={option.disabled}
      class={cn(
        'group/radio relative flex w-full cursor-pointer items-start gap-3 text-left outline-none',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        'disabled:cursor-not-allowed data-disabled:cursor-not-allowed',
        variant === 'card'
          ? cn(
              'min-h-11 rounded-xl border bg-card p-4 shadow-xs transition-colors duration-150',
              'hover:bg-muted/60 data-[state=checked]:border-primary data-[state=checked]:bg-accent',
              'data-[state=checked]:ring-1 data-[state=checked]:ring-primary',
              'data-disabled:opacity-60 data-disabled:hover:bg-card',
            )
          : 'min-h-11 rounded-lg px-1 py-2.5 data-disabled:opacity-60',
      )}
    >
      {#snippet children({ checked })}
        <span
          class={cn(
            'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border bg-card shadow-xs transition-colors',
            // Checked is a primary fill with a primary-foreground dot, like the
            // checkbox: a lone lime dot on a light card would not read.
            checked ? 'border-primary bg-primary' : 'border-input',
            invalid && !checked && 'border-destructive',
          )}
          aria-hidden="true"
        >
          {#if checked}<span class="size-2 rounded-full bg-primary-foreground"></span>{/if}
        </span>
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="text-sm leading-5 font-medium text-foreground" lang={option.lang}
            >{option.label}</span
          >
          {#if option.description}
            <span class="text-sm leading-5 text-muted-foreground">{option.description}</span>
          {/if}
        </span>
        {#if trailing}{@render trailing(option)}{/if}
      {/snippet}
    </RadioGroupPrimitive.Item>
  {/each}
</RadioGroupPrimitive.Root>
