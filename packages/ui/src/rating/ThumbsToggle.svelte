<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * Thumbs up or down, or neither (dish and delivery ratings, CX9): two
   * toggle buttons in a named group. Tapping the chosen one again clears it,
   * so every answer stays optional. Both buttons look the same until chosen.
   */
  type Thumb = 'up' | 'down';
  interface Props {
    value?: Thumb | null;
    onValueChange?: (value: Thumb | null) => void;
    /** Names the group (e.g. the dish). */
    'aria-label'?: string;
    'aria-labelledby'?: string;
    upLabel?: string;
    downLabel?: string;
    disabled?: boolean;
    class?: string;
  }
  let {
    value = $bindable(null),
    onValueChange,
    'aria-label': ariaLabel,
    'aria-labelledby': labelledBy,
    upLabel = m.ui_thumbs_up(),
    downLabel = m.ui_thumbs_down(),
    disabled = false,
    class: className,
  }: Props = $props();

  function choose(t: Thumb) {
    value = value === t ? null : t;
    onValueChange?.(value);
  }
  const btn =
    'inline-flex size-11 cursor-pointer items-center justify-center rounded-full border border-border bg-background text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50';
</script>

<div role="group" aria-label={ariaLabel} aria-labelledby={ariaLabel ? undefined : labelledBy} class={cn('inline-flex items-center gap-2', className)}>
  <button
    type="button"
    class={cn(btn, value === 'up' && 'border-success bg-success-soft text-success-soft-foreground')}
    aria-pressed={value === 'up'}
    aria-label={upLabel}
    data-thumb="up"
    {disabled}
    onclick={() => choose('up')}
  >
    <Icon name="thumb-up" variant={value === 'up' ? 'duotone' : 'linear'} size={20} />
  </button>
  <button
    type="button"
    class={cn(btn, value === 'down' && 'border-foreground bg-muted text-foreground')}
    aria-pressed={value === 'down'}
    aria-label={downLabel}
    data-thumb="down"
    {disabled}
    onclick={() => choose('down')}
  >
    <Icon name="thumb-down" variant={value === 'down' ? 'duotone' : 'linear'} size={20} />
  </button>
</div>
