<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * A server delta in words (analytics-brief §5.2): arrow + amount +
   * comparison ("▲ 12% vs last Sat by 14:05"). Tone is a status token, and
   * the meaning is always in the text too: "up", "down", "new", "no change".
   * `new` is a zero base (no percentage). Nothing here computes the delta.
   */
  interface Props {
    direction: 'up' | 'down' | 'flat' | 'new';
    /** "12%"; ignored for `new` and `flat`. */
    amount: string;
    tone?: 'success' | 'destructive' | 'muted';
    /** "vs last Sat by 14:05". */
    context?: string | null;
    class?: string;
  }

  let { direction, amount, tone = 'muted', context = null, class: className }: Props = $props();

  const toneClass = $derived(
    tone === 'success'
      ? 'text-success'
      : tone === 'destructive'
        ? 'text-destructive'
        : 'text-muted-foreground',
  );
</script>

<span
  class={cn('inline-flex flex-wrap items-center gap-x-1 text-[0.8125rem] leading-5', className)}
  data-delta={direction}
>
  <span class={cn('inline-flex items-center gap-0.5 font-medium tabular-nums', toneClass)}>
    {#if direction === 'up'}
      <Icon name="arrow-up" size={16} />
      <span class="sr-only">{m.ui_delta_up_by()}</span>{amount}
    {:else if direction === 'down'}
      <Icon name="arrow-down" size={16} />
      <span class="sr-only">{m.ui_delta_down_by()}</span>{amount}
    {:else if direction === 'new'}
      {m.ui_delta_new()}
    {:else}
      {m.ui_delta_no_change()}
    {/if}
  </span>
  {#if context}<span class="text-muted-foreground">{context}</span>{/if}
</span>
