<script lang="ts">
  import { callNumber, toPresentedError, type PosOpenOrder } from '@ocopus/client-core';
  import type { OrderType } from '@ocopus/domain/browser';
  import {
    Badge,
    Button,
    DropdownMenu,
    EmptyState,
    ErrorState,
    Icon,
    IconButton,
    Skeleton,
    cn,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { m } from '@ocopus/i18n/messages';
  import { orderKindLabel, orderStatusLabel, orderTypeLabel } from '$lib/i18n/labels';
  import { money } from './money';
  import { businessVertical } from '$lib/i18n/vertical';
  import TodaysBills from './TodaysBills.svelte';

  /**
   * Open orders (pos-redesign-brief §11): every order not yet paid, from
   * `GET …/orders/active`. Plain rows: the readable number, where it is,
   * how long ago, the kitchen status in words and the balance due, with
   * Pay, KOT and (dine-in, not yet cooking) Add items.
   */
  interface Props {
    orders: readonly PosOpenOrder[] | undefined;
    loading: boolean;
    error: unknown;
    now: number;
    tenant: string;
    /**
     * CQ-17a (V-8): the till's order types (`access.orderTypes`). The filter
     * tabs come from these, not a fixed dine-in / takeaway pair, so a shop's
     * till never shows restaurant tabs.
     */
    orderTypes: readonly OrderType[];
    canAddRound: boolean;
    canPrintKot: boolean;
    /** False while offline read only (READ-08): payments wait for the server. */
    canPay?: boolean;
    onRetry: () => void;
    onPay: (orderId: string) => void;
    onKot: (orderId: string) => void;
    onRound: (order: PosOpenOrder) => void;
    onClose: () => void;
    /** CQ-14 (V-9): the business and its time zone, for "Today's bills". */
    businessId: string;
    timezone: string;
    /** CQ-14: start a return from a paid bill; null = not here. */
    onReturn?: ((orderId: string) => void) | null;
  }

  let {
    orders,
    loading,
    error,
    now,
    tenant,
    orderTypes,
    canAddRound,
    canPrintKot,
    canPay = true,
    onRetry,
    onPay,
    onKot,
    onRound,
    onClose,
    businessId,
    timezone,
    onReturn = null,
  }: Props = $props();
  /** CQ-14 (V-9): unpaid orders, or today's paid bills (per-bill amounts only). */
  type View = 'open' | 'bills';
  let view = $state<View>('open');
  const viewLabel = (v: View) => (v === 'open' ? m.pos_open_title() : m.pos_bills_title());
  const vertical = $derived(businessVertical());

  type Filter = 'all' | string;
  let filter = $state<Filter>('all');
  // One tab per order type on offer, plus any type an open order still
  // carries (an app order, or a type switched off since), so no order is
  // unreachable. A single type needs no tabs.
  const typeTabs = $derived.by(() => {
    const types: string[] = [...orderTypes];
    for (const o of orders ?? []) if (!types.includes(o.orderType)) types.push(o.orderType);
    return types;
  });
  const tabs = $derived<readonly Filter[]>(typeTabs.length > 1 ? ['all', ...typeTabs] : []);
  // A tab that went away (its last order paid) falls back to All.
  const active = $derived<Filter>(tabs.includes(filter) ? filter : 'all');
  const list = $derived((orders ?? []).filter((o) => active === 'all' || o.orderType === active));
  const count = (key: Filter) =>
    key === 'all'
      ? (orders?.length ?? 0)
      : (orders ?? []).filter((o) => o.orderType === key).length;
  const STATUS: Record<
    string,
    { label: () => string; tone: 'neutral' | 'info' | 'success' | 'warning' }
  > = {
    active: { label: () => orderStatusLabel('active'), tone: 'neutral' },
    pending_approval: { label: m.pos_open_status_awaiting_approval, tone: 'warning' },
    preparing: { label: () => orderStatusLabel('preparing'), tone: 'info' },
    ready: { label: () => orderStatusLabel('ready'), tone: 'success' },
    serving: { label: () => orderStatusLabel('serving'), tone: 'neutral' },
  };
  function age(iso: string): string {
    const n = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
    return n >= 60
      ? m.pos_elapsed_hm({ hours: Math.floor(n / 60), minutes: n % 60 })
      : m.pos_elapsed_m({ minutes: n });
  }
  const filterLabel = (key: Filter) => (key === 'all' ? m.common_all() : orderTypeLabel(key));
</script>

<!-- A named section (a region): its header stays a heading row, not a page banner. -->
<section
  class="flex h-full min-h-0 animate-panel-in flex-col bg-background"
  aria-label={m.pos_open_title()}
>
  <header class="flex shrink-0 flex-col gap-3 border-b px-4 py-3 sm:px-6">
    <div class="flex items-center justify-between gap-3">
      <h2 class="text-[1.0625rem] leading-6 font-semibold text-foreground">{viewLabel(view)}</h2>
      <IconButton label={m.pos_back_to_menu({ vertical })} icon="close" onclick={onClose} />
    </div>
    <div class="flex flex-wrap gap-2" role="group" aria-label={m.pos_bills_view()}>
      {#each ['open', 'bills'] as const as v (v)}
        <Button
          variant="outline"
          class={cn(
            'h-12 rounded-full px-4 shadow-none',
            view === v && 'border-transparent bg-accent text-accent-foreground',
          )}
          aria-pressed={view === v}
          onclick={() => (view = v)}
          data-panel-view={v}>{viewLabel(v)}</Button
        >
      {/each}
    </div>
    {#if view === 'open' && tabs.length > 0}
      <div class="flex flex-wrap gap-2" role="group" aria-label={m.pos_open_show()} data-type-tabs>
        {#each tabs as key (key)}
          <Button
            variant="outline"
            class={cn(
              'h-12 rounded-full px-4 shadow-none',
              active === key && 'border-transparent bg-accent text-accent-foreground',
            )}
            aria-pressed={active === key}
            onclick={() => (filter = key)}
          >
            {filterLabel(key)}<span class="text-xs text-muted-foreground tabular-nums"
              >{count(key)}</span
            >
          </Button>
        {/each}
      </div>
    {/if}
  </header>

  <div class="min-h-0 flex-1 overflow-y-auto">
    {#if view === 'bills'}
      <TodaysBills {businessId} {tenant} {timezone} {onReturn} />
    {:else if error && !orders}
      <!-- A failed refresh keeps the saved orders on screen (OFF-04b). -->
      <div class="p-6">
        <ErrorState
          level={3}
          title={m.pos_open_load_failed()}
          message={toPresentedError(error).message}
          {onRetry}
          class="items-start text-left"
        />
      </div>
    {:else if loading && !orders}
      <div class="flex flex-col divide-y" aria-busy="true">
        <span class="sr-only">{m.pos_open_loading()}</span>
        {#each Array.from({ length: 5 }, (_, i) => i) as i (i)}
          <div class="flex h-18 items-center gap-4 px-6">
            <Skeleton class="h-5 w-14" /><Skeleton class="h-4 w-40" /><Skeleton
              class="ml-auto h-5 w-20"
            />
          </div>
        {/each}
      </div>
    {:else if list.length === 0}
      <div class="p-6">
        <EmptyState
          align="start"
          icon="open-orders"
          level={3}
          title={m.pos_open_empty_title()}
          description={m.pos_open_empty_body({ vertical })}
        />
      </div>
    {:else}
      <ul class="flex flex-col divide-y" aria-label={m.pos_open_unpaid_list()}>
        {#each list as o (o.id)}
          {@const st = STATUS[o.status] ?? {
            label: () => orderStatusLabel(o.status),
            tone: 'neutral' as const,
          }}
          <li class="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
            <span
              class="w-16 shrink-0 font-mono text-[1.0625rem] leading-6 font-semibold text-foreground"
              >{callNumber(o)}</span
            >
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="truncate text-[0.9375rem] text-foreground">
                {orderKindLabel(o)}{o.tableNumber ? ` · ${o.tableNumber}` : ''}
              </span>
              <span class="text-[0.8125rem] text-muted-foreground">
                {m.pos_items_age({ count: o.itemCount, age: age(o.createdAt) })}
              </span>
            </span>
            <Badge tone={st.tone}>{st.label()}</Badge>
            <span
              class="w-24 text-right text-[0.9375rem] font-semibold text-foreground tabular-nums"
              >{money(o.balanceDueMinor, o.currency)}</span
            >
            <span class="flex items-center gap-1">
              <Button class="h-12" disabled={!canPay} onclick={() => onPay(o.id)}
                >{m.pos_pay()}</Button
              >
              {#if canPrintKot}
                <Button
                  variant="outline"
                  class="h-12"
                  onclick={() => onKot(o.id)}
                  aria-label={m.pos_kot_print_for({ number: callNumber(o) })}>KOT</Button
                >
              {/if}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger>
                  {#snippet child({ props })}
                    <IconButton
                      {...props}
                      label={m.pos_more_for_order({ number: callNumber(o) })}
                      icon="more"
                    />
                  {/snippet}
                </DropdownMenu.Trigger>
                <DropdownMenu.Content align="end" class="min-w-52">
                  {#if canAddRound && o.orderType === 'dine_in' && o.canAddRound}
                    <DropdownMenu.Item onSelect={() => onRound(o)}
                      ><Icon name="plus" />{m.pos_add_items()}</DropdownMenu.Item
                    >
                  {/if}
                  <DropdownMenu.Item onSelect={() => goto(`${tenant}/orders/${o.id}`)}>
                    <Icon name="orders" />{m.pos_open_order_page()}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Root>
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</section>
