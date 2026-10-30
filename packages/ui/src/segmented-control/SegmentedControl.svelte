<script lang="ts" module>
  import type { IconName } from '../icons/registry';

  export interface SegmentOption {
    value: string;
    label: string;
    icon?: IconName;
    disabled?: boolean;
    /** A true count shown after the label in a chip ("New 5"). */
    count?: number | null;
    /** The label's own language when it differs from the page (`हिन्दी` in a language picker). */
    lang?: string;
  }
</script>

<script lang="ts">
  import { RadioGroup as RadioGroupPrimitive } from 'bits-ui';
  import Icon from '../icons/Icon.svelte';
  import { getFieldContext, mergeDescribedBy } from '../field/context';
  import { cn } from '../utils';

  /**
   * A short set of exclusive choices drawn as one track with the chosen
   * segment raised (order type, tender). It is a radio group underneath:
   * one tab stop, arrow keys move and select, and the group needs a name
   * (`aria-label`, `aria-labelledby`, or a surrounding `Field.Root` + `Field.Label`). `size="touch"` is 48 px tall.
   */
  interface Props {
    value?: string;
    options: readonly SegmentOption[];
    onValueChange?: (value: string) => void;
    size?: 'md' | 'touch';
    /** Stretch the segments to fill the width. */
    block?: boolean;
    /** Classes for each segment's text, e.g. a container query that hides it (`@max-[40rem]:sr-only`) so an icon segment stays named. */
    labelClass?: string;
    disabled?: boolean;
    'aria-label'?: string;
    'aria-labelledby'?: string;
    'aria-describedby'?: string;
    class?: string;
  }

  let {
    value = $bindable(''),
    options,
    onValueChange,
    size = 'md',
    block = false,
    labelClass,
    disabled,
    'aria-label': ariaLabel,
    'aria-labelledby': labelledBy,
    'aria-describedby': describedBy,
    class: className,
  }: Props = $props();

  // Inside a Field the label, description and error name and describe the group.
  const field = getFieldContext();
</script>

<RadioGroupPrimitive.Root
  bind:value
  {onValueChange}
  disabled={disabled ?? field?.disabled}
  orientation="horizontal"
  id={field?.controlId}
  aria-label={ariaLabel}
  aria-labelledby={ariaLabel ? undefined : (labelledBy ?? field?.labelId)}
  aria-describedby={mergeDescribedBy(field, describedBy)}
  aria-invalid={field?.invalid || undefined}
  class={cn(
    'inline-flex max-w-full gap-1 overflow-x-auto rounded-xl bg-muted p-1',
    block && 'flex w-full',
    className,
  )}
>
  {#each options as option (option.value)}
    <RadioGroupPrimitive.Item
      value={option.value}
      disabled={option.disabled}
      class={cn(
        'inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg px-3.5 text-sm font-medium whitespace-nowrap',
        'text-muted-foreground transition-colors outline-none hover:text-foreground',
        'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
        'data-[state=checked]:bg-background data-[state=checked]:text-foreground data-[state=checked]:shadow-xs',
        'data-disabled:cursor-not-allowed data-disabled:opacity-50',
        'relative after:absolute after:inset-x-0 after:-inset-y-1',
        size === 'touch' ? 'h-11 min-w-12' : 'h-10 min-w-11',
        // Never narrower than its words: a longer label (Hindi, Marathi) scrolls the row instead of overlapping.
        block && 'min-w-max flex-1',
      )}
    >
      {#if option.icon}<Icon name={option.icon} class="size-4" />{/if}
      {#if labelClass || option.lang}<span class={labelClass} lang={option.lang}
          >{option.label}</span
        >{:else}{option.label}{/if}
      {#if option.count !== undefined && option.count !== null}
        <span
          class="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-foreground/8 px-1.5 text-xs font-semibold tabular-nums"
          >{option.count}</span
        >
      {/if}
    </RadioGroupPrimitive.Item>
  {/each}
</RadioGroupPrimitive.Root>
