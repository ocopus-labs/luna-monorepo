<script lang="ts">
  import type { OrderView } from '@ocopus/client-core';
  import { deriveReadiness } from '@ocopus/domain/browser';
  import { StatusBadge, cn } from '@ocopus/ui';
  import { orderStatus } from './format';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Kitchen progress for a row (orders-kds-brief §5.1): a segmented bar and
   * "3/5 ready" while lines are mixed, otherwise the order status in words.
   * Cancelled lines don't count (ORD-FR-53).
   */
  let { order, class: className }: { order: OrderView; class?: string } = $props();
  const r = $derived(deriveReadiness(order.lines));
  const mixed = $derived(r.total > 1 && r.ready + r.served > 0 && !r.allReady);
  const segments = $derived(Math.min(r.total, 6));
  const filled = $derived(
    r.total === 0 ? 0 : Math.round(((r.ready + r.served) / r.total) * segments),
  );
  const status = $derived(orderStatus(order.status));
</script>

{#if mixed}
  <span class={cn('inline-flex items-center gap-2', className)}>
    <span class="flex gap-0.5" aria-hidden="true">
      {#each Array.from({ length: segments }, (_, i) => i) as i (i)}
        <span
          class={cn('h-1.5 w-3 rounded-full', i < filled ? 'bg-success' : 'bg-muted-foreground/25')}
        ></span>
      {/each}
    </span>
    <span class="text-[0.8125rem] whitespace-nowrap text-muted-foreground tabular-nums"
      >{m.orders_ready_count({ done: r.ready + r.served, total: r.total })}</span
    >
  </span>
{:else}
  <StatusBadge
    tone={status.tone === 'primary' ? 'info' : status.tone}
    label={status.label}
    class={className}
  />
{/if}
