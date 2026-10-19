<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  import Input from '../input/Input.svelte';
  import { getFieldContext } from '../field/context';
  import { cn } from '../utils';
  import { m } from '@ocopus/i18n/messages';

  /**
   * A − [points] + control for paying with loyalty points (customers-brief
   * §5.3). The number can be typed (digits only) or stepped by `step`; it is
   * kept within `min`…`max`, which the caller takes from the server's offer.
   * Arrow keys step, Page Up/Down step ten times, Home/End go to the bounds.
   * The buttons are 48 px (POS targets). Inside a `Field.Root` the field's
   * label names the number; otherwise `label` does.
   */
  interface Props {
    value: number;
    min?: number;
    max: number;
    step?: number;
    /** What the number is, for the buttons' names and when there is no Field label. */
    label?: string;
    disabled?: boolean;
    onValueChange?: (value: number) => void;
    class?: string;
  }

  let {
    value,
    min = 0,
    max,
    step = 10,
    label: labelProp,
    disabled = false,
    onValueChange,
    class: className,
  }: Props = $props();

  const label = $derived(labelProp ?? m.ui_cc_points());
  const field = getFieldContext();
  // A disabled Field disables the whole stepper.
  const off = $derived(disabled || !!field?.disabled);
  const lo = $derived(Math.max(0, Math.trunc(min)));
  const hi = $derived(Math.max(lo, Math.trunc(max)));
  /** What is typed, while it is being typed; `null` = show `value`. */
  let draft = $state<string | null>(null);
  let input = $state<HTMLInputElement | null>(null);

  const clamp = (n: number) => Math.min(hi, Math.max(lo, Math.trunc(n)));

  function set(next: number) {
    const v = clamp(next);
    draft = null;
    // The field shows the kept number even when it didn't change (typed past the max).
    if (input) input.value = String(v);
    if (v !== value) onValueChange?.(v);
  }

  function commit() {
    if (draft === null) return;
    const n = draft === '' ? lo : Number(draft);
    set(Number.isFinite(n) ? n : value);
  }

  function keys(event: KeyboardEvent) {
    const by: Record<string, () => number> = {
      ArrowUp: () => value + step,
      ArrowDown: () => value - step,
      PageUp: () => value + step * 10,
      PageDown: () => value - step * 10,
      Home: () => lo,
      End: () => hi,
    };
    if (event.key === 'Enter') {
      commit();
      return;
    }
    const to = by[event.key];
    if (!to) return;
    event.preventDefault();
    commit();
    set(to());
  }

  const buttonClass = cn(
    'inline-flex size-12 shrink-0 cursor-pointer items-center justify-center text-foreground transition-colors',
    'hover:bg-muted focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring',
    'disabled:pointer-events-none disabled:opacity-40',
  );
</script>

<div
  role="group"
  aria-label={field ? undefined : label}
  aria-labelledby={field ? field.labelId : undefined}
  class={cn('inline-flex items-stretch rounded-lg border bg-card shadow-xs', className)}
  data-points-stepper
>
  <button
    type="button"
    class={cn(buttonClass, 'rounded-l-lg border-r')}
    aria-label={m.ui_cc_points_fewer({ what: label.toLowerCase() })}
    disabled={off || value <= lo}
    onclick={() => set(value - step)}
  >
    <Icon name="minus" class="size-4" />
  </button>
  <Input
    bind:ref={input}
    type="text"
    inputmode="numeric"
    autocomplete="off"
    role="spinbutton"
    aria-label={field ? undefined : label}
    aria-valuenow={value}
    aria-valuemin={lo}
    aria-valuemax={hi}
    disabled={off}
    value={draft ?? String(value)}
    class="h-12 min-w-0 flex-1 rounded-none border-0 text-center text-lg font-semibold tabular-nums shadow-none sm:text-lg"
    oninput={(e) => {
      const clean = e.currentTarget.value.replace(/\D/g, '').slice(0, 9);
      if (clean !== e.currentTarget.value) e.currentTarget.value = clean;
      draft = clean;
    }}
    onblur={commit}
    onkeydown={keys}
  />
  <button
    type="button"
    class={cn(buttonClass, 'rounded-r-lg border-l')}
    aria-label={m.ui_cc_points_more({ what: label.toLowerCase() })}
    disabled={off || value >= hi}
    onclick={() => set(value + step)}
  >
    <Icon name="plus" class="size-4" />
  </button>
</div>
