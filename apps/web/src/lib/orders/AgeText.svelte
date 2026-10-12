<script lang="ts">
  import { ageBand, lateByMinutes } from '@ocopus/domain/browser';
  import { Icon, cn } from '@ocopus/ui';
  import { ageText } from './format';

  /**
   * How long an order has been open, in words: warning text from 10 min,
   * destructive from 15, and a "Late" pill past the order's own target time
   * (ORD-FR-55). Words carry it; colour only reinforces.
   */
  interface Props {
    from: string;
    target?: string | null;
    now: number;
    thresholds?: { warnMinutes: number; criticalMinutes: number };
    suffix?: string;
    class?: string;
  }
  let { from, target = null, now, thresholds, suffix = '', class: className }: Props = $props();
  const band = $derived(ageBand(now - Date.parse(from), thresholds));
  const late = $derived(lateByMinutes(target, now));
</script>

<span class={cn('inline-flex items-center gap-2 whitespace-nowrap', className)}>
  <span
    class={cn(
      'text-sm tabular-nums',
      band === 'normal' && 'text-muted-foreground',
      band === 'warning' && 'font-medium text-warning',
      band === 'critical' && 'font-medium text-destructive',
    )}>{ageText(from, now)}{suffix}</span
  >
  {#if late}
    <span
      class="inline-flex h-6 items-center gap-1 rounded-md bg-destructive-soft px-1.5 text-xs font-semibold text-destructive-soft-foreground"
      title="Past its target time by {late} min"
    >
      <Icon name="late" class="size-3.5" />Late<span class="sr-only"> by {late} min</span>
    </span>
  {/if}
</span>
