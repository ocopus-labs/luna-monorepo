<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { formatMoney, localOrderLabel, type LocalOrderView } from '@ocopus/client-core';
  import { localOrderClosed, localOrderFromServer, type LocalOrder } from '@ocopus/domain/browser';
  import { Badge, Button, EmptyState, ErrorState, IconButton, Skeleton } from '@ocopus/ui';
  import { offlineOutbox } from '$lib/offline/outbox.svelte';
  import { orderTypeLabel } from '$lib/i18n/labels';

  /**
   * Open orders while offline (OFF-04, offline-write-brief §2.2, §4.4): the
   * orders this till holds, its own (taken offline, "Not sent" until the
   * server has them) and those saved before the outage. Tap one to add
   * items, print, take cash, void, discount, complete or cancel it.
   */
  interface Props {
    /** The open orders saved before the outage (raw server DTOs from the device cache). */
    saved: readonly unknown[];
    currency: string;
    now: number;
    onOpen: (order: LocalOrder, mine: boolean) => void;
    onClose: () => void;
  }
  let { saved, currency, now, onOpen, onClose }: Props = $props();

  let local = $state.raw<LocalOrderView[] | null>(null);
  let loadError = $state<string | null>(null);
  let attempt = $state(0);
  $effect(() => {
    void offlineOutbox.version;
    void attempt;
    loadError = null;
    offlineOutbox.openOrders().then(
      (v) => (local = v),
      (e) => (loadError = e instanceof Error ? e.message : m.offline_orders_read_failed()),
    );
  });

  interface Row {
    order: LocalOrder;
    pending: number;
    mine: boolean;
    uncertain: boolean;
  }
  const rows = $derived.by((): Row[] | null => {
    if (!local) return null;
    const seen = new Set(local.map((v) => v.order.id));
    const own: Row[] = local
      .filter((v) => !localOrderClosed(v.order))
      .map((v) => ({
        order: v.order,
        pending: v.pendingCount,
        mine: v.order.localCommands.length > 0 || v.order.source === 'local',
        uncertain: v.summary.moneyUncertain === true,
      }));
    const before: Row[] = saved.flatMap((raw) => {
      const o = localOrderFromServer(raw);
      if (!o || seen.has(o.id) || localOrderClosed(o)) return [];
      return [{ order: o, pending: 0, mine: false, uncertain: !o.paymentIdsKnown }];
    });
    return [...own, ...before].sort((a, b) => b.order.createdAt.localeCompare(a.order.createdAt));
  });

  const fmt = (n: number) => formatMoney(n.toFixed(2), currency);
  function age(iso: string): string {
    const n = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
    return n >= 60
      ? m.offline_age_hours({ hours: Math.floor(n / 60), minutes: n % 60 })
      : m.offline_age_minutes({ minutes: n });
  }
</script>

<div
  class="flex h-full min-h-0 animate-panel-in flex-col bg-background"
  role="region"
  aria-label={m.offline_orders_title()}
  data-offline-orders
>
  <header class="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3 sm:px-6">
    <div>
      <h2 class="text-[1.0625rem] leading-6 font-semibold text-foreground">
        {m.offline_orders_title()}
      </h2>
      <p class="text-sm text-muted-foreground">{m.offline_orders_subtitle()}</p>
    </div>
    <IconButton label={m.offline_back_to_menu()} icon="close" size="touch" onclick={onClose} />
  </header>
  <div class="min-h-0 flex-1 overflow-y-auto">
    {#if loadError}
      <div class="p-6">
        <ErrorState
          level={3}
          title={m.offline_orders_load_failed()}
          message={loadError}
          onRetry={() => (attempt += 1)}
          class="items-start text-left"
        />
      </div>
    {:else if rows === null}
      <div class="flex flex-col divide-y" aria-busy="true">
        <span class="sr-only">{m.offline_orders_loading()}</span>
        {#each [0, 1, 2, 3] as i (i)}
          <div class="flex h-18 items-center gap-4 px-6">
            <Skeleton class="h-5 w-14" /><Skeleton class="h-4 w-40" /><Skeleton
              class="ml-auto h-5 w-20"
            />
          </div>
        {/each}
      </div>
    {:else if rows.length === 0}
      <div class="p-6">
        <EmptyState
          align="start"
          icon="open-orders"
          level={3}
          title={m.offline_orders_empty()}
          description={m.offline_orders_empty_body()}
        />
      </div>
    {:else}
      <ul class="flex flex-col divide-y" aria-label={m.offline_orders_list()}>
        {#each rows as r (r.order.id)}
          <li
            class="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6"
            data-offline-order={r.order.id}
          >
            <span
              class="w-16 shrink-0 font-mono text-[1.0625rem] leading-6 font-semibold text-foreground"
              >{localOrderLabel(r.order)}</span
            >
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="truncate text-[0.9375rem] text-foreground">
                {orderTypeLabel(r.order.orderType)}{r.order.tableNumber
                  ? ` · ${r.order.tableNumber}`
                  : ''}
              </span>
              <span class="text-[0.8125rem] text-muted-foreground">
                {m.offline_item_count({
                  count: r.order.items.filter((i) => i.status !== 'cancelled').length,
                })} · {age(r.order.createdAt)}{r.order.localRef ? ` · ${r.order.localRef}` : ''}
              </span>
            </span>
            {#if r.pending > 0}
              <Badge tone="warning">{m.offline_not_sent()}</Badge>
            {:else if !r.mine}
              <Badge tone="neutral">{m.offline_saved_earlier()}</Badge>
            {/if}
            <span
              class="w-24 text-right text-[0.9375rem] font-semibold text-foreground tabular-nums"
              >{r.uncertain ? m.offline_checking() : fmt(r.order.balanceDue)}</span
            >
            <Button
              size="touch"
              variant="outline"
              aria-label={m.offline_open_order({ label: localOrderLabel(r.order) })}
              onclick={() => onOpen(r.order, r.mine)}>{m.common_open()}</Button
            >
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</div>
