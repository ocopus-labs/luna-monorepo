<script lang="ts">
  import { callNumber, toPresentedError, type PosOpenOrder } from '@ocopus/client-core';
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
  import { ORDER_TYPE_LABELS } from './access';
  import { money } from './money';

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
    canAddRound: boolean;
    canPrintKot: boolean;
    /** False while offline read only (READ-08): payments wait for the server. */
    canPay?: boolean;
    onRetry: () => void;
    onPay: (orderId: string) => void;
    onKot: (orderId: string) => void;
    onRound: (order: PosOpenOrder) => void;
    onClose: () => void;
  }

  let {
    orders,
    loading,
    error,
    now,
    tenant,
    canAddRound,
    canPrintKot,
    canPay = true,
    onRetry,
    onPay,
    onKot,
    onRound,
    onClose,
  }: Props = $props();

  type Filter = 'all' | 'dine_in' | 'takeaway';
  let filter = $state<Filter>('all');
  const list = $derived((orders ?? []).filter((o) => filter === 'all' || o.orderType === filter));
  const counts = $derived({
    all: orders?.length ?? 0,
    dine_in: (orders ?? []).filter((o) => o.orderType === 'dine_in').length,
    takeaway: (orders ?? []).filter((o) => o.orderType === 'takeaway').length,
  });
  const STATUS: Record<
    string,
    { label: string; tone: 'neutral' | 'info' | 'success' | 'warning' }
  > = {
    active: { label: 'Sent', tone: 'neutral' },
    pending_approval: { label: 'Awaiting approval', tone: 'warning' },
    preparing: { label: 'Preparing', tone: 'info' },
    ready: { label: 'Ready', tone: 'success' },
    serving: { label: 'Served', tone: 'neutral' },
  };
  function age(iso: string): string {
    const n = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
    return n >= 60 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${n} min`;
  }
</script>

<div
  class="flex h-full min-h-0 animate-panel-in flex-col bg-background"
  role="region"
  aria-label="Open orders"
>
  <header class="flex shrink-0 flex-col gap-3 border-b px-4 py-3 sm:px-6">
    <div class="flex items-center justify-between gap-3">
      <h2 class="text-[1.0625rem] leading-6 font-semibold text-foreground">Open orders</h2>
      <IconButton label="Back to the menu" icon="close" onclick={onClose} />
    </div>
    <div class="flex flex-wrap gap-2" role="group" aria-label="Show">
      {#each [['all', 'All'], ['dine_in', 'Dine-in'], ['takeaway', 'Takeaway']] as const as [key, label] (key)}
        <Button
          variant="outline"
          class={cn(
            'h-12 rounded-full px-4 shadow-none',
            filter === key && 'border-transparent bg-accent text-accent-foreground',
          )}
          aria-pressed={filter === key}
          onclick={() => (filter = key)}
        >
          {label}<span class="text-xs text-muted-foreground tabular-nums">{counts[key]}</span>
        </Button>
      {/each}
    </div>
  </header>

  <div class="min-h-0 flex-1 overflow-y-auto">
    <!-- A failed refresh keeps the saved orders on screen (OFF-04b). -->
    {#if error && !orders}
      <div class="p-6">
        <ErrorState
          level={3}
          title="Couldn't load open orders"
          message={toPresentedError(error).message}
          {onRetry}
          class="items-start text-left"
        />
      </div>
    {:else if loading && !orders}
      <div class="flex flex-col divide-y" aria-busy="true">
        <span class="sr-only">Loading open orders…</span>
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
          title="No open orders"
          description="Orders sent to the kitchen and not yet paid show here."
        />
      </div>
    {:else}
      <ul class="flex flex-col divide-y" aria-label="Unpaid orders">
        {#each list as o (o.id)}
          {@const st = STATUS[o.status] ?? { label: o.status, tone: 'neutral' as const }}
          <li class="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
            <span
              class="w-16 shrink-0 font-mono text-[1.0625rem] leading-6 font-semibold text-foreground"
              >{callNumber(o)}</span
            >
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="truncate text-[0.9375rem] text-foreground">
                {ORDER_TYPE_LABELS[o.orderType as keyof typeof ORDER_TYPE_LABELS] ??
                  o.orderType}{o.tableNumber ? ` · ${o.tableNumber}` : ''}
              </span>
              <span class="text-[0.8125rem] text-muted-foreground">
                {o.itemCount}
                {o.itemCount === 1 ? 'item' : 'items'} · {age(o.createdAt)}
              </span>
            </span>
            <Badge tone={st.tone}>{st.label}</Badge>
            <span
              class="w-24 text-right text-[0.9375rem] font-semibold text-foreground tabular-nums"
              >{money(o.balanceDueMinor, o.currency)}</span
            >
            <span class="flex items-center gap-1">
              <Button class="h-12" disabled={!canPay} onclick={() => onPay(o.id)}>Pay</Button>
              {#if canPrintKot}
                <Button
                  variant="outline"
                  class="h-12"
                  onclick={() => onKot(o.id)}
                  aria-label="Print KOT for {callNumber(o)}">KOT</Button
                >
              {/if}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger>
                  {#snippet child({ props })}
                    <IconButton {...props} label="More for order {callNumber(o)}" icon="more" />
                  {/snippet}
                </DropdownMenu.Trigger>
                <DropdownMenu.Content align="end" class="min-w-52">
                  {#if canAddRound && o.orderType === 'dine_in' && o.canAddRound}
                    <DropdownMenu.Item onSelect={() => onRound(o)}
                      ><Icon name="plus" />Add items</DropdownMenu.Item
                    >
                  {/if}
                  <DropdownMenu.Item onSelect={() => goto(`${tenant}/orders/${o.id}`)}>
                    <Icon name="orders" />Open order page
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Root>
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</div>
