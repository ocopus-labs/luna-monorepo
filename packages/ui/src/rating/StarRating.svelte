<script lang="ts">
  import { RadioGroup as RadioGroupPrimitive } from 'bits-ui';
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import { getFieldContext, mergeDescribedBy } from '../field/context';
  import { cn } from '../utils';

  /**
   * Choose 1–5 stars (reviews, CX9). A radio group underneath: one tab stop,
   * arrow keys move and select, each star is named "4 of 5 stars", and the
   * stars up to the chosen one fill. Every star is the same size and colour
   * whatever is chosen: nothing nudges towards five. 48 px targets.
   */
  interface Props {
    value?: number;
    onValueChange?: (value: number) => void;
    /**
     * A star was chosen on purpose: a click or tap, or Enter/Space on the
     * focused star; never an arrow key moving through the stars (WCAG 3.2.2).
     */
    onCommit?: (value: number) => void;
    disabled?: boolean;
    size?: 'md' | 'lg';
    /** The star's name; default "{n} of 5 stars". */
    starLabel?: (n: number) => string;
    'aria-label'?: string;
    'aria-labelledby'?: string;
    'aria-describedby'?: string;
    class?: string;
  }

  let {
    value = $bindable(0),
    onValueChange,
    onCommit,
    disabled,
    size = 'lg',
    starLabel = (n: number) => m.ui_star_rating_value({ n }),
    'aria-label': ariaLabel,
    'aria-labelledby': labelledBy,
    'aria-describedby': describedBy,
    class: className,
  }: Props = $props();

  const field = getFieldContext();
  let hover = $state(0);
  const shown = $derived(hover || value);
</script>

<RadioGroupPrimitive.Root
  value={value ? String(value) : ''}
  onValueChange={(v) => {
    const n = Number(v);
    if (n >= 1 && n <= 5) {
      value = n;
      onValueChange?.(n);
    }
  }}
  disabled={disabled ?? field?.disabled}
  orientation="horizontal"
  loop={false}
  id={field?.controlId}
  aria-label={ariaLabel}
  aria-labelledby={ariaLabel ? undefined : (labelledBy ?? field?.labelId)}
  aria-describedby={mergeDescribedBy(field, describedBy)}
  class={cn('inline-flex items-center gap-1', className)}
  onpointerleave={() => (hover = 0)}
>
  {#each [1, 2, 3, 4, 5] as n (n)}
    <RadioGroupPrimitive.Item
      value={String(n)}
      aria-label={starLabel(n)}
      data-star={n}
      onclick={() => onCommit?.(n)}
      onpointerenter={(e: PointerEvent) => {
        if (e.pointerType === 'mouse') hover = n;
      }}
      class={cn(
        'inline-flex cursor-pointer items-center justify-center rounded-full outline-none',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        'data-disabled:cursor-not-allowed data-disabled:opacity-50',
        'transition-transform motion-safe:active:scale-90',
        size === 'lg' ? 'size-12' : 'size-11',
      )}
    >
      <Icon
        name="favourite"
        variant={n <= shown ? 'duotone' : 'linear'}
        size={24}
        class={cn(size === 'lg' ? 'size-9' : 'size-7', n <= shown ? 'text-warning-soft-foreground' : 'text-muted-foreground')}
      />
    </RadioGroupPrimitive.Item>
  {/each}
</RadioGroupPrimitive.Root>
