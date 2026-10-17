<script lang="ts">
  import { formatTime, localOrderLabel, type LocalOrderView } from '@ocopus/client-core';
  import { StatusBadge } from '@ocopus/ui';
  import { orderStatus, placeLabel } from './format';

  /**
   * Orders this device holds that the server hasn't got yet (OFF-04b,
   * offline-write-brief §12.6): taken offline here, or changed offline
   * here, "Not sent" until they sync. They appear at once in the orders
   * list, and leave it once the server has them (its list then shows them).
   * No amounts: the list is the same for every role.
   */
  interface Props {
    views: readonly LocalOrderView[];
    timeZone: string;
    noun?: string;
  }
  let { views, timeZone, noun = 'orders' }: Props = $props();

  const label = (v: LocalOrderView) => localOrderLabel(v.order);

  const rows = $derived(
    views
      .filter(
        // Only work the server doesn't have yet: a synced order closed online
        // keeps an open local copy forever (its close never went through the outbox).
        (v) => v.pendingCount > 0,
      )
      .toSorted((a, b) => b.order.createdAt.localeCompare(a.order.createdAt)),
  );
</script>

{#if rows.length > 0}
  <section aria-labelledby="on-device-title" class="flex min-w-0 flex-col" data-local-orders>
    <div class="flex items-baseline justify-between gap-4 border-b pb-3">
      <h2 id="on-device-title" class="text-base font-semibold text-foreground">On this device</h2>
      <span class="text-xs text-muted-foreground">
        {rows.length}
        {rows.length === 1 ? noun.replace(/s$/, '') : noun} not sent yet
      </span>
    </div>
    <ul class="flex flex-col divide-y">
      {#each rows as v (v.order.id)}
        {@const st = orderStatus(v.order.status)}
        <li class="flex min-h-12 items-center gap-3 py-2.5" data-local-order={v.order.id}>
          <span class="w-16 shrink-0 truncate text-sm font-medium tabular-nums">
            {label(v)}
          </span>
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="truncate text-sm">
              {placeLabel({ orderType: v.order.orderType, tableNumber: v.order.tableNumber ?? null })}
            </span>
            <span class="truncate text-xs text-muted-foreground">
              {formatTime(v.order.createdAt, { timeZone })} · {v.order.items.length}
              {v.order.items.length === 1 ? 'item' : 'items'}
            </span>
          </span>
          <StatusBadge tone={st.tone} label={st.label} />
          {#if v.pendingCount > 0}
            <StatusBadge tone="warning" label="Waiting to send" />
          {/if}
        </li>
      {/each}
    </ul>
  </section>
{/if}
