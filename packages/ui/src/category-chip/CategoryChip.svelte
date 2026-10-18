<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/registry';
  import { cn } from '../utils';

  /**
   * A menu section on the till (U03): a raised card with a 24 px duotone
   * glyph, the name and "N items". The selected one is a soft primary tint
   * with primary text, never a heavy outline. `size="pill"` is the compact
   * 48 px form for narrow screens. Renders a `tab` when given `role="tab"`.
   */
  interface Props extends Omit<HTMLButtonAttributes, 'children'> {
    label: string;
    count: number;
    icon: IconName;
    selected?: boolean;
    size?: 'card' | 'pill';
    ref?: HTMLButtonElement | null;
  }

  let {
    label,
    count,
    icon,
    selected = false,
    size = 'card',
    ref = $bindable(null),
    class: className,
    ...rest
  }: Props = $props();
</script>

<button
  bind:this={ref}
  type="button"
  class={cn(
    'flex shrink-0 cursor-pointer items-center transition-[background-color,box-shadow,color] duration-150 select-none',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
    size === 'card'
      ? 'h-[5.75rem] w-[6.5rem] flex-col justify-center gap-1 rounded-[1.125rem] px-2'
      : 'h-12 gap-2 rounded-full px-4',
    selected
      ? 'bg-accent text-accent-foreground ring-1 ring-primary/30'
      : 'bg-card text-foreground shadow-xs ring-1 ring-border/60 hover:shadow-sm',
    className,
  )}
  {...rest}
>
  {#if size === 'card'}
    <Icon
      name={icon}
      variant="duotone"
      size={24}
      class={selected ? 'text-accent-foreground' : 'text-muted-foreground'}
    />
    <span class="max-w-full truncate text-sm leading-5 font-semibold">{label}</span>
    <span
      class={cn(
        'text-xs tabular-nums',
        selected ? 'text-accent-foreground' : 'text-muted-foreground',
      )}
    >
      {m.ui_chip_items({ count })}
    </span>
  {:else}
    <Icon
      name={icon}
      variant="duotone"
      size={20}
      class={selected ? 'text-accent-foreground' : 'text-primary'}
    />
    <span class="text-sm font-semibold">{label}</span>
    <span
      class={cn(
        'text-xs tabular-nums',
        selected ? 'text-accent-foreground' : 'text-muted-foreground',
      )}>{count}</span
    >
  {/if}
</button>
