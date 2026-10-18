<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * A − n + quantity control (PRD 03 POS-FR-13, -59). The buttons are the
   * controls; the number between them is announced with the group's label
   * ("Quantity of Masala chai: 2"). At the minimum, `onRemove` turns the
   * minus into a remove button instead of stopping, so a line can be taken
   * off from the same place it is counted. `size="touch"` gives the 48 px
   * POS targets.
   */
  interface Props {
    value: number;
    /** What is being counted, for the accessible names ("Masala chai"). */
    label: string;
    min?: number;
    max?: number;
    /** `compact` draws 32 px buttons with 48 px hit areas (the ticket's line actions). */
    size?: 'md' | 'touch' | 'compact';
    disabled?: boolean;
    onValueChange?: (value: number) => void;
    /**
     * A mouse shortcut beside a control that already has a keyboard path (a
     * bill line's hover −/+): the buttons leave the Tab order and the group is
     * hidden from assistive tech, so each line stays one Tab stop.
     */
    pointerOnly?: boolean;
    /** Shown at `min`: the minus becomes "Remove". */
    onRemove?: () => void;
    class?: string;
  }

  let {
    value,
    label,
    min = 1,
    max = 999,
    size = 'md',
    disabled = false,
    pointerOnly = false,
    onValueChange,
    onRemove,
    class: className,
  }: Props = $props();

  const atMin = $derived(value <= min);
  const removes = $derived(atMin && !!onRemove);
  const box = $derived(
    size === 'touch'
      ? 'size-12'
      : size === 'compact'
        ? 'relative size-8 rounded-lg bg-muted after:absolute after:-inset-2'
        : 'size-11',
  );

  function step(delta: number) {
    if (delta < 0 && removes) {
      onRemove?.();
      return;
    }
    const next = Math.min(max, Math.max(min, value + delta));
    if (next !== value) onValueChange?.(next);
  }
</script>

<div
  role="group"
  aria-label={m.ui_quantity_of({ item: label })}
  aria-hidden={pointerOnly || undefined}
  class={cn(
    'inline-flex items-center',
    size === 'compact' ? 'gap-1.5' : 'rounded-lg border bg-card shadow-xs',
    className,
  )}
>
  <button
    tabindex={pointerOnly ? -1 : undefined}
    type="button"
    class={cn(
      'inline-flex cursor-pointer items-center justify-center rounded-l-lg text-foreground transition-colors',
      'hover:bg-muted focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring',
      'disabled:pointer-events-none disabled:opacity-40',
      removes && 'text-destructive',
      box,
    )}
    aria-label={removes
      ? m.ui_quantity_remove({ item: label })
      : m.ui_quantity_less({ item: label })}
    disabled={disabled || (atMin && !onRemove)}
    onclick={() => step(-1)}
  >
    <Icon name={removes ? 'trash' : 'minus'} class="size-4" />
  </button>
  <span
    class="min-w-9 px-1 text-center text-base font-semibold tabular-nums"
    aria-live="polite"
    aria-atomic="true"
    data-quantity>{value}</span
  >
  <button
    tabindex={pointerOnly ? -1 : undefined}
    type="button"
    class={cn(
      'inline-flex cursor-pointer items-center justify-center rounded-r-lg text-foreground transition-colors',
      'hover:bg-muted focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring',
      'disabled:pointer-events-none disabled:opacity-40',
      box,
    )}
    aria-label={m.ui_quantity_more({ item: label })}
    disabled={disabled || value >= max}
    onclick={() => step(1)}
  >
    <Icon name="plus" class="size-4" />
  </button>
</div>
